/**
 * Db.gs — schema-driven Google Sheets table layer.
 *
 * Every "table" is a worksheet in a single spreadsheet ("SplitSpend DB").
 * Row 1 holds headers; each row is an object. Writes go through a script lock
 * to avoid interleaved appends from concurrent requests. A per-execution
 * in-memory cache avoids re-reading sheets within one request.
 *
 * All dates are stored as ISO strings (yyyy-MM-dd or full ISO) to keep
 * timezone behaviour predictable.
 */

var DB_NAME = 'SplitSpend DB';
var DB_ID_PROPERTY = 'DB_SPREADSHEET_ID';

/** Table schemas. First column of every table is its id column. */
var SCHEMA = {
  Users: ['userId', 'email', 'name', 'passwordHash', 'salt', 'createdAt', 'lastLoginAt', 'status'],
  Sessions: ['token', 'userId', 'createdAt', 'expiresAt'],
  ResetTokens: ['token', 'userId', 'createdAt', 'expiresAt', 'used'],
  Groups: ['groupId', 'name', 'type', 'currency', 'ownerId', 'inviteCode', 'syncSecret', 'createdAt', 'archived'],
  GroupMembers: ['groupId', 'userId', 'joinedAt', 'role'],
  Expenses: ['expenseId', 'groupId', 'type', 'payerId', 'amount', 'currency', 'fxRate', 'baseAmount',
             'categoryId', 'walletId', 'note', 'date', 'createdAt', 'createdBy', 'splitMode', 'extra'],
  ExpenseSplits: ['splitId', 'expenseId', 'groupId', 'userId', 'amountOwed'],
  Payments: ['paymentId', 'groupId', 'fromUserId', 'toUserId', 'amount', 'currency', 'baseAmount',
             'note', 'date', 'createdAt', 'createdBy'],
  Comments: ['commentId', 'expenseId', 'groupId', 'userId', 'text', 'createdAt'],
  Activity: ['activityId', 'groupId', 'userId', 'type', 'message', 'createdAt'],
  Categories: ['categoryId', 'name', 'icon', 'color', 'scope', 'ownerId', 'groupId'],
  Wallets: ['walletId', 'groupId', 'name', 'type', 'currency', 'openingBalance', 'archived', 'createdAt'],
  Budgets: ['budgetId', 'groupId', 'month', 'categoryId', 'limitAmount', 'createdAt'],
  Recurring: ['recurringId', 'groupId', 'template', 'frequency', 'nextRunDate', 'active', 'createdBy', 'createdAt'],
  Meta: ['key', 'value']
};

var TABLE_CACHE_ = {};   // per-execution cache: tableName -> rows[]
var SS_CACHE_ = null;    // per-execution Spreadsheet handle
var SHEET_CACHE_ = {};   // per-execution verified Sheet handles

function getSpreadsheet_() {
  if (SS_CACHE_) return SS_CACHE_;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(DB_ID_PROPERTY);
  if (id) {
    try {
      SS_CACHE_ = SpreadsheetApp.openById(id);
      return SS_CACHE_;
    } catch (err) {
      // Stale id — fall through and create a new one.
    }
  }
  var ss = SpreadsheetApp.create(DB_NAME);
  props.setProperty(DB_ID_PROPERTY, ss.getId());
  // Remove the default empty sheet that create() adds.
  var sheets = ss.getSheets();
  for (var i = 1; i < sheets.length; i++) {
    ss.deleteSheet(sheets[i]);
  }
  SS_CACHE_ = ss;
  return ss;
}

function ensureSheetHeaders_(sheet, headers, firstRowValues) {
  var needsHeader = false;
  for (var i = 0; i < headers.length; i++) {
    if (!firstRowValues || firstRowValues[i] !== headers[i]) { needsHeader = true; break; }
  }
  if (needsHeader) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return needsHeader;
}

function getSheet_(name) {
  if (SHEET_CACHE_[name]) return SHEET_CACHE_[name];
  var headers = SCHEMA[name];
  if (!headers) throw new Error('Unknown table: ' + name);
  var spreadsheet = getSpreadsheet_();
  var sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    ensureSheetHeaders_(sheet, headers, null);
  } else {
    var current = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
    ensureSheetHeaders_(sheet, headers, current);
  }
  SHEET_CACHE_[name] = sheet;
  return sheet;
}

/** Read all rows of a table as objects (cached per execution, single Sheets RPC read). */
function table_(name) {
  if (TABLE_CACHE_[name]) return TABLE_CACHE_[name];
  var headers = SCHEMA[name];
  if (!headers) throw new Error('Unknown table: ' + name);
  var spreadsheet = getSpreadsheet_();
  var sheet = SHEET_CACHE_[name] || spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    ensureSheetHeaders_(sheet, headers, null);
    SHEET_CACHE_[name] = sheet;
    TABLE_CACHE_[name] = [];
    return TABLE_CACHE_[name];
  }
  var lastRow = sheet.getLastRow();
  var rows = [];
  if (lastRow < 1) {
    ensureSheetHeaders_(sheet, headers, null);
  } else {
    var allValues = sheet.getRange(1, 1, lastRow, headers.length).getValues();
    if (!SHEET_CACHE_[name]) {
      ensureSheetHeaders_(sheet, headers, allValues[0]);
    }
    for (var i = 1; i < allValues.length; i++) {
      var row = allValues[i];
      var empty = true;
      for (var j = 0; j < row.length; j++) {
        if (row[j] !== '' && row[j] !== null) { empty = false; break; }
      }
      if (empty) continue;
      var obj = {};
      for (var k = 0; k < headers.length; k++) {
        obj[headers[k]] = row[k];
      }
      rows.push(obj);
    }
  }
  SHEET_CACHE_[name] = sheet;
  TABLE_CACHE_[name] = rows;
  return rows;
}

function invalidateTable_(name) {
  delete TABLE_CACHE_[name];
}

function idField_(name) {
  var headers = SCHEMA[name];
  if (!headers) throw new Error('Unknown table: ' + name);
  return headers[0];
}

/** Insert a row. Generates an id if the id field is empty. Returns the row. */
function insert_(name, row) {
  var headers = SCHEMA[name];
  var idCol = idField_(name);
  var record = {};
  for (var i = 0; i < headers.length; i++) {
    record[headers[i]] = (row[headers[i]] !== undefined && row[headers[i]] !== null) ? row[headers[i]] : '';
  }
  if (!record[idCol]) {
    record[idCol] = Utilities.getUuid();
  }
  var sheet = getSheet_(name);
  var values = headers.map(function (h) { return record[h]; });
  sheet.appendRow(values);
  invalidateTable_(name);
  return record;
}

/** Query rows by predicate. Returns array of row objects. */
function query_(name, predicate) {
  var rows = table_(name);
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    if (predicate(rows[i])) out.push(rows[i]);
  }
  return out;
}

function findById_(name, id) {
  var idCol = idField_(name);
  var rows = table_(name);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][idCol]) === String(id)) return rows[i];
  }
  return null;
}

/**
 * Update the row whose id column equals idValue. patch contains column->value.
 * Returns the updated row or null if not found.
 */
function update_(name, idValue, patch) {
  var headers = SCHEMA[name];
  var idCol = idField_(name);
  var sheet = getSheet_(name);
  var rows = table_(name);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][idCol]) === String(idValue)) {
      var sheetRow = i + 2; // header is row 1
      for (var col in patch) {
        if (!patch.hasOwnProperty(col)) continue;
        if (headers.indexOf(col) === -1) continue;
        var colIndex = headers.indexOf(col) + 1;
        sheet.getRange(sheetRow, colIndex).setValue(patch[col]);
      }
      invalidateTable_(name);
      // Return merged row
      var merged = {};
      for (var h = 0; h < headers.length; h++) {
        merged[headers[h]] = patch.hasOwnProperty(headers[h]) ? patch[headers[h]] : rows[i][headers[h]];
      }
      return merged;
    }
  }
  return null;
}

/** Delete the row whose id column equals idValue. Returns true if deleted. */
function delete_(name, idValue) {
  var idCol = idField_(name);
  var sheet = getSheet_(name);
  var rows = table_(name);
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][idCol]) === String(idValue)) {
      sheet.deleteRow(i + 2);
      invalidateTable_(name);
      return true;
    }
  }
  return false;
}

/** Delete all rows matching predicate (used for group deletion cascades and composite-key tables). */
function deleteWhere_(name, predicate) {
  var sheet = getSheet_(name);
  var rows = table_(name);
  var rowIndices = [];
  for (var i = 0; i < rows.length; i++) {
    if (predicate(rows[i])) rowIndices.push(i);
  }
  // Delete from bottom up so sheet row indexes stay valid.
  for (var k = rowIndices.length - 1; k >= 0; k--) {
    sheet.deleteRow(rowIndices[k] + 2);
  }
  if (rowIndices.length) invalidateTable_(name);
  return rowIndices.length;
}

/* ------------------------------------------------------------------ */
/* Locking                                                                */
/* ------------------------------------------------------------------ */

/**
 * Run fn() while holding the script lock (retries with short sleeps).
 * Prevents concurrent appends from clobbering each other.
 */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  var got = false;
  for (var i = 0; i < 25; i++) {
    if (lock.tryLock(800)) { got = true; break; }
  }
  if (!got) {
    throw apiError_('BUSY', 'The server is busy. Please try again in a moment.');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Meta (key/value) + data versioning                                     */
/* ------------------------------------------------------------------ */

function metaGet_(key, fallback) {
  var rows = query_('Meta', function (r) { return r.key === key; });
  if (!rows.length) return fallback;
  var v = rows[0].value;
  try { return JSON.parse(v); } catch (err) { return v; }
}

function metaSet_(key, value) {
  var rows = query_('Meta', function (r) { return r.key === key; });
  var encoded = (typeof value === 'string') ? value : JSON.stringify(value);
  if (!rows.length) {
    insert_('Meta', { key: key, value: encoded });
  } else {
    // Meta rows are keyed by the 'key' column (first column = id field).
    update_('Meta', rows[0].key, { value: encoded });
  }
  invalidateTable_('Meta');
}

/** Bump the per-group data version so polling clients notice changes. */
function bumpVersion_(groupId) {
  var key = 'v:' + groupId;
  metaSet_(key, Date.now());
}
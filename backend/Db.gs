/**
 * Db.gs — schema-driven Google Sheets table layer engineered for concurrent users.
 *
 * Every "table" is a worksheet in a single spreadsheet ("SplitSpend DB").
 * Row 1 holds headers; each row is an object.
 *
 * Concurrency & performance guarantees:
 * 1. Re-entrant script locking (`withLock_`): ALL writes (insert, insertMany,
 *    update, delete, deleteWhere) execute inside `LockService.getScriptLock()`.
 * 2. Fresh reads inside locks: acquiring the lock clears `TABLE_CACHE_` and
 *    bypasses `CacheService` so row indexes are always 100% authoritative.
 * 3. Atomic commit before unlock: `SpreadsheetApp.flush()` runs BEFORE releasing
 *    the lock, followed by bumping versioned `CacheService` generation keys so
 *    concurrent readers immediately see fresh data without race conditions.
 * 4. Shared RAM read cache (`CacheService.getScriptCache()`): read-only queries
 *    across concurrent users hit shared RAM (~5ms) instead of hammering Google
 *    Sheets read quotas.
 * 5. Batch writes: `update_` writes the full row in one `setValues()` call and
 *    `insertMany_` writes multiple rows in one `setValues()` call to minimize
 *    lock hold duration.
 */

var DB_NAME = 'SplitSpend DB';
var DB_ID_PROPERTY = 'DB_SPREADSHEET_ID';
var CACHE_TTL_SEC = 180;
var CACHE_GEN_TTL_SEC = 21600; // 6 hours
var CACHE_MAX_BYTES = 90000;   // Stay safely under CacheService 100KB entry limit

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
var LOCK_DEPTH_ = 0;     // re-entrant lock depth for current execution
var DIRTY_TABLES_ = {};  // tables mutated while holding the script lock

/* ------------------------------------------------------------------ */
/* Shared cross-execution CacheService helpers                        */
/* ------------------------------------------------------------------ */

function scriptCache_() {
  try {
    return CacheService.getScriptCache();
  } catch (err) {
    return null;
  }
}

function cacheGenKey_(name) {
  return 'g:' + name;
}

function cacheTableKey_(name, gen) {
  return 't:' + name + ':' + gen;
}

function bumpTableCacheGen_(tables) {
  var cache = scriptCache_();
  if (!cache || !tables.length) return;
  try {
    var stamp = String(Date.now()) + '_' + Math.random().toString(36).slice(2, 6);
    var map = {};
    for (var i = 0; i < tables.length; i++) {
      map[cacheGenKey_(tables[i])] = stamp;
    }
    cache.putAll(map, CACHE_GEN_TTL_SEC);
  } catch (err) {
    // Non-fatal: reads will still work directly from Sheets
  }
}

function readTableFromSharedCache_(name) {
  var cache = scriptCache_();
  if (!cache) return { hit: false, gen: '0' };
  try {
    var gen = cache.get(cacheGenKey_(name)) || '0';
    var raw = cache.get(cacheTableKey_(name, gen));
    if (raw) {
      return { hit: true, gen: gen, rows: JSON.parse(raw) };
    }
    return { hit: false, gen: gen };
  } catch (err) {
    return { hit: false, gen: '0' };
  }
}

function writeTableToSharedCache_(name, gen, rows) {
  var cache = scriptCache_();
  if (!cache) return;
  try {
    var encoded = JSON.stringify(rows);
    if (encoded.length <= CACHE_MAX_BYTES) {
      cache.put(cacheTableKey_(name, gen), encoded, CACHE_TTL_SEC);
    }
  } catch (err) {
    // Non-fatal
  }
}

/* ------------------------------------------------------------------ */
/* Spreadsheet & Sheet access                                         */
/* ------------------------------------------------------------------ */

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

/**
 * Read all rows of a table as objects.
 * - Outside a write lock: uses per-execution RAM + versioned shared CacheService (~5ms).
 * - Inside a write lock: bypasses CacheService and reads authoritative rows from Sheets.
 */
function table_(name) {
  if (TABLE_CACHE_[name]) return TABLE_CACHE_[name];
  var headers = SCHEMA[name];
  if (!headers) throw new Error('Unknown table: ' + name);

  var cacheGen = '0';
  if (LOCK_DEPTH_ === 0) {
    var cached = readTableFromSharedCache_(name);
    if (cached.hit) {
      TABLE_CACHE_[name] = cached.rows;
      return cached.rows;
    }
    cacheGen = cached.gen;
  }

  var spreadsheet = getSpreadsheet_();
  var sheet = SHEET_CACHE_[name] || spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    ensureSheetHeaders_(sheet, headers, null);
    SHEET_CACHE_[name] = sheet;
    TABLE_CACHE_[name] = [];
    if (LOCK_DEPTH_ === 0) writeTableToSharedCache_(name, cacheGen, []);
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
  if (LOCK_DEPTH_ === 0) {
    writeTableToSharedCache_(name, cacheGen, rows);
  }
  return rows;
}

function invalidateTable_(name) {
  delete TABLE_CACHE_[name];
  if (LOCK_DEPTH_ > 0) {
    DIRTY_TABLES_[name] = true;
  } else {
    bumpTableCacheGen_([name]);
  }
}

function idField_(name) {
  var headers = SCHEMA[name];
  if (!headers) throw new Error('Unknown table: ' + name);
  return headers[0];
}

/* ------------------------------------------------------------------ */
/* Writes (automatically serialized via re-entrant withLock_)         */
/* ------------------------------------------------------------------ */

/** Insert a single row. Generates an id if the id field is empty. Returns the row. */
function insert_(name, row) {
  return withLock_(function () {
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
  });
}

/** Batch-insert multiple rows in a single Sheets RPC call. Returns inserted row objects. */
function insertMany_(name, rows) {
  if (!rows || !rows.length) return [];
  if (rows.length === 1) return [insert_(name, rows[0])];
  return withLock_(function () {
    var headers = SCHEMA[name];
    var idCol = idField_(name);
    var records = [];
    var matrix = [];
    for (var r = 0; r < rows.length; r++) {
      var src = rows[r] || {};
      var record = {};
      var line = [];
      for (var i = 0; i < headers.length; i++) {
        var h = headers[i];
        var val = (src[h] !== undefined && src[h] !== null) ? src[h] : '';
        if (h === idCol && !val) val = Utilities.getUuid();
        record[h] = val;
        line.push(val);
      }
      records.push(record);
      matrix.push(line);
    }
    var sheet = getSheet_(name);
    var startRow = Math.max(sheet.getLastRow() + 1, 2);
    sheet.getRange(startRow, 1, matrix.length, headers.length).setValues(matrix);
    invalidateTable_(name);
    return records;
  });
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
 * Update the row whose id column equals idValue in ONE batch setValues() call.
 * Returns the updated row or null if not found.
 */
function update_(name, idValue, patch) {
  return withLock_(function () {
    var headers = SCHEMA[name];
    var idCol = idField_(name);
    var sheet = getSheet_(name);
    var rows = table_(name);
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][idCol]) === String(idValue)) {
        var sheetRow = i + 2; // header is row 1
        var merged = {};
        var mergedValues = [];
        for (var h = 0; h < headers.length; h++) {
          var colName = headers[h];
          var val = patch.hasOwnProperty(colName) ? patch[colName] : rows[i][colName];
          merged[colName] = val;
          mergedValues.push(val);
        }
        sheet.getRange(sheetRow, 1, 1, headers.length).setValues([mergedValues]);
        invalidateTable_(name);
        return merged;
      }
    }
    return null;
  });
}

/** Delete the row whose id column equals idValue. Returns true if deleted. */
function delete_(name, idValue) {
  return withLock_(function () {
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
  });
}

/** Delete all rows matching predicate (used for group deletion cascades and composite-key tables). */
function deleteWhere_(name, predicate) {
  return withLock_(function () {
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
  });
}

/* ------------------------------------------------------------------ */
/* Re-entrant Script Locking                                          */
/* ------------------------------------------------------------------ */

/**
 * Run fn() while holding the script lock (re-entrant).
 * - Clears per-execution cache on lock entry so mutations see fresh sheet rows.
 * - Flushes writes to Google Sheets and bumps shared CacheService generation
 *   keys BEFORE releasing the lock so concurrent users never read stale rows.
 */
function withLock_(fn) {
  if (LOCK_DEPTH_ > 0) {
    LOCK_DEPTH_ += 1;
    try {
      return fn();
    } finally {
      LOCK_DEPTH_ -= 1;
    }
  }

  var lock = LockService.getScriptLock();
  var got = false;
  for (var i = 0; i < 30; i++) {
    if (lock.tryLock(800)) { got = true; break; }
    Utilities.sleep(80 + Math.floor(Math.random() * 140));
  }
  if (!got) {
    throw apiError_('BUSY', 'The server is busy with another update. Please try again in a moment.');
  }

  LOCK_DEPTH_ = 1;
  TABLE_CACHE_ = {};
  DIRTY_TABLES_ = {};
  try {
    return fn();
  } finally {
    var dirty = Object.keys(DIRTY_TABLES_);
    try {
      if (dirty.length) {
        SpreadsheetApp.flush();
        bumpTableCacheGen_(dirty);
      }
    } catch (flushErr) {
      console.error('Flush/cache-bump error: ' + flushErr);
    } finally {
      DIRTY_TABLES_ = {};
      LOCK_DEPTH_ = 0;
      lock.releaseLock();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Meta (key/value) + data versioning                                 */
/* ------------------------------------------------------------------ */

function metaGet_(key, fallback) {
  var rows = query_('Meta', function (r) { return r.key === key; });
  if (!rows.length) return fallback;
  var v = rows[0].value;
  try { return JSON.parse(v); } catch (err) { return v; }
}

function metaSet_(key, value) {
  return withLock_(function () {
    var rows = query_('Meta', function (r) { return r.key === key; });
    var encoded = (typeof value === 'string') ? value : JSON.stringify(value);
    if (!rows.length) {
      insert_('Meta', { key: key, value: encoded });
    } else {
      update_('Meta', rows[0].key, { value: encoded });
    }
    invalidateTable_('Meta');
  });
}

/** Bump the per-group data version monotonically so concurrent clients never miss updates. */
function bumpVersion_(groupId) {
  return withLock_(function () {
    var key = 'v:' + groupId;
    var prev = Number(metaGet_(key, 0)) || 0;
    var next = Math.max(prev + 1, Date.now());
    metaSet_(key, next);
    return next;
  });
}
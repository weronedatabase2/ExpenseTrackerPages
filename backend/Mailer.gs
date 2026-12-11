/**
 * Mailer.gs — transactional email via MailApp (sends from the script owner's
 * Google account).
 *
 * Deliverability best practices applied:
 * - Always sends multipart plain-text `body` + clean `htmlBody` (never HTML-only).
 * - Sets a clear sender display `name` ("SplitSpend").
 * - Avoids emojis in subject lines, automated-script footers, and placeholder links.
 */

var Mailer = {};

Mailer.send_ = function (to, subject, plainBody, htmlBody) {
  try {
    MailApp.sendEmail({
      to: to,
      subject: subject,
      name: APP_NAME,
      body: plainBody,
      htmlBody: htmlBody
    });
    return true;
  } catch (err) {
    console.error('Mail send failed: ' + err);
    return false;
  }
};

function mailShell_(title, innerHtml) {
  return '' +
    '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;max-width:540px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;color:#111827;line-height:1.5">' +
    '<h2 style="margin:0 0 12px;font-size:18px;color:#111827">' + title + '</h2>' +
    innerHtml +
    '<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #f3f4f6;font-size:12px;color:#6b7280">SplitSpend</p>' +
    '</div>';
}

Mailer.sendWelcome_ = function (email, name) {
  var safeName = name || 'there';
  var plain = [
    'Hi ' + safeName + ',',
    '',
    'Your SplitSpend account is ready. You can now create or join a group to track shared expenses, wallets, and budgets.',
    '',
    'To invite others, open any group and share its 6-character invite code.',
    '',
    'SplitSpend'
  ].join('\n');

  var html = mailShell_(
    'Welcome to SplitSpend, ' + escapeHtml_(safeName),
    '<p style="color:#374151;margin:0 0 12px">Your SplitSpend account is ready. You can now create or join a group to track shared expenses, wallets, and budgets.</p>' +
    '<p style="color:#374151;margin:0">To invite others, open any group and share its 6-character invite code.</p>'
  );

  Mailer.send_(email, 'Welcome to SplitSpend', plain, html);
};

Mailer.sendPasswordReset_ = function (email, name, token, frontendUrl) {
  var safeName = name || 'there';
  var hasLink = Boolean(frontendUrl);
  var link = hasLink ? (frontendUrl + '/?reset=' + encodeURIComponent(token)) : '';

  var plainLines = [
    'Hi ' + safeName + ',',
    '',
    'We received a request to reset your SplitSpend password. This reset code expires in 30 minutes.',
    ''
  ];
  if (hasLink) {
    plainLines.push('Open this link to choose a new password:');
    plainLines.push(link);
    plainLines.push('');
    plainLines.push('Or paste this reset code directly in the app:');
  } else {
    plainLines.push('Paste this reset code directly in the SplitSpend app:');
  }
  plainLines.push(token);
  plainLines.push('');
  plainLines.push('If you did not request a password reset, you can safely ignore this message.');
  plainLines.push('');
  plainLines.push('SplitSpend');

  var ctaHtml = hasLink
    ? '<p style="margin:20px 0"><a href="' + escapeHtml_(link) + '" style="background:#059669;color:#ffffff;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">Choose a new password</a></p>' +
      '<p style="color:#4b5563;font-size:13px;margin:0 0 12px">Or paste this reset code into the app:<br><code style="background:#f3f4f6;color:#111827;padding:4px 8px;border-radius:6px;display:inline-block;margin-top:6px;font-family:monospace">' + escapeHtml_(token) + '</code></p>'
    : '<p style="color:#4b5563;font-size:13px;margin:16px 0">Paste this reset code into the app:<br><code style="background:#f3f4f6;color:#111827;padding:4px 8px;border-radius:6px;display:inline-block;margin-top:6px;font-family:monospace">' + escapeHtml_(token) + '</code></p>';

  var html = mailShell_(
    'Reset your SplitSpend password',
    '<p style="color:#374151;margin:0 0 12px">Hi ' + escapeHtml_(safeName) + ',</p>' +
    '<p style="color:#374151;margin:0 0 12px">We received a request to reset your SplitSpend password. This link expires in 30 minutes.</p>' +
    ctaHtml +
    '<p style="color:#6b7280;font-size:13px;margin:12px 0 0">If you did not request this, you can safely ignore this email.</p>'
  );

  Mailer.send_(email, 'Reset your SplitSpend password', plainLines.join('\n'), html);
};

Mailer.sendPasswordChanged_ = function (email, name) {
  var safeName = name || 'there';
  var plain = [
    'Hi ' + safeName + ',',
    '',
    'Your SplitSpend password was changed and other active sessions were signed out.',
    '',
    'If you did not make this change, reset your password right away.',
    '',
    'SplitSpend'
  ].join('\n');

  var html = mailShell_(
    'Your SplitSpend password was changed',
    '<p style="color:#374151;margin:0 0 12px">Hi ' + escapeHtml_(safeName) + ',</p>' +
    '<p style="color:#374151;margin:0 0 12px">Your SplitSpend password was changed and other active sessions were signed out.</p>' +
    '<p style="color:#6b7280;font-size:13px;margin:0">If you did not make this change, reset your password right away.</p>'
  );

  Mailer.send_(email, 'Your SplitSpend password was changed', plain, html);
};

function escapeHtml_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
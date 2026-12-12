/**
 * Examination Centre — Google Apps Script Web App for Google Drive File CRUD
 * Deploy as Web App: Execute as "Me", Who has access: "Anyone"
 * Set Script Property SHARED_SECRET (optional) to match APPS_SCRIPT_SECRET env var.
 */

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents || '{}');
    var expectedSecret = PropertiesService.getScriptProperties().getProperty('SHARED_SECRET');
    if (expectedSecret && payload.secret !== expectedSecret) {
      return jsonResponse({ error: 'Unauthorized Apps Script caller' });
    }

    var action = payload.action;
    if (action === 'UPLOAD') {
      return handleUpload(payload);
    } else if (action === 'UPDATE') {
      return handleUpdate(payload);
    } else if (action === 'DELETE') {
      return handleDelete(payload);
    } else if (action === 'GET_BASE64') {
      return handleGetBase64(payload);
    }

    return jsonResponse({ error: 'Unsupported action: ' + action });
  } catch (err) {
    return jsonResponse({ error: err.message || String(err) });
  }
}

function getOrCreateFolderPath(folderPath) {
  var root = DriveApp.getRootFolder();
  var parts = ('ExaminationCentre/' + (folderPath || 'misc')).split('/').filter(function(p) {
    return p && p.trim().length > 0;
  });
  var current = root;
  for (var i = 0; i < parts.length; i++) {
    var name = parts[i].trim();
    var iter = current.getFoldersByName(name);
    if (iter.hasNext()) {
      current = iter.next();
    } else {
      current = current.createFolder(name);
    }
  }
  return current;
}

function handleUpload(payload) {
  var folder = getOrCreateFolderPath(payload.folderPath);
  var bytes = Utilities.base64Decode(payload.base64Data);
  var blob = Utilities.newBlob(bytes, payload.mimeType || 'application/octet-stream', payload.fileName || 'file');
  var file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  var fileId = file.getId();
  return jsonResponse({
    fileId: fileId,
    directUrl: 'https://lh3.googleusercontent.com/d/' + fileId,
    viewUrl: 'https://drive.google.com/file/d/' + fileId + '/preview',
    downloadUrl: 'https://drive.google.com/uc?export=download&id=' + fileId
  });
}

function handleUpdate(payload) {
  var existingFile = DriveApp.getFileById(payload.fileId);
  var parentIter = existingFile.getParents();
  var parent = parentIter.hasNext() ? parentIter.next() : DriveApp.getRootFolder();

  var mimeType = payload.mimeType || existingFile.getMimeType();
  var fileName = payload.fileName || existingFile.getName();
  var bytes = Utilities.base64Decode(payload.base64Data);
  var blob = Utilities.newBlob(bytes, mimeType, fileName);

  // Move old version to trash and create clean replacement, or use Drive Advanced Service update
  existingFile.setTrashed(true);
  var newFile = parent.createFile(blob);
  newFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  var fileId = newFile.getId();

  return jsonResponse({
    fileId: fileId,
    directUrl: 'https://lh3.googleusercontent.com/d/' + fileId,
    viewUrl: 'https://drive.google.com/file/d/' + fileId + '/preview',
    downloadUrl: 'https://drive.google.com/uc?export=download&id=' + fileId
  });
}

function handleDelete(payload) {
  var file = DriveApp.getFileById(payload.fileId);
  file.setTrashed(true);
  return jsonResponse({ success: true, fileId: payload.fileId });
}

function handleGetBase64(payload) {
  var file = DriveApp.getFileById(payload.fileId);
  var blob = file.getBlob();
  var base64Data = Utilities.base64Encode(blob.getBytes());
  return jsonResponse({
    fileId: payload.fileId,
    fileName: file.getName(),
    mimeType: blob.getContentType(),
    base64Data: base64Data
  });
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

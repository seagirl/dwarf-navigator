const path = require('path');

let rootPath = null;
let settingReader = () => undefined;

function setWorkspace({ rootPath: root, getSetting }) {
    rootPath = root || null;
    settingReader = typeof getSetting === 'function' ? getSetting : () => undefined;
}

function getRootPath() {
    return rootPath;
}

function getSetting(key, defaultValue) {
    const value = settingReader(key);
    return value === undefined || value === null ? defaultValue : value;
}

function asRelativePath(filePath) {
    if (!rootPath) return filePath;
    const rel = path.relative(rootPath, filePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return filePath;
    return rel.split(path.sep).join('/');
}

module.exports = { setWorkspace, getRootPath, getSetting, asRelativePath };

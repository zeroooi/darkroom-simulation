const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('darkroomWindow', { usesInsetTitleBar: process.platform === 'darwin' });

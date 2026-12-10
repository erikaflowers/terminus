// Tells the page it's inside the desktop app (so it can leave room for the window buttons).
// Exposes nothing that can reach the Mac: no Node, no files, no shell.
'use strict';
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('terminusApp', { app: true, platform: process.platform });
window.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('in-app', 'mac'));

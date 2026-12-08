// PROTOTYPE preload: exposes a tiny IPC bridge to the spike page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('riff', {
  start: (s) => ipcRenderer.invoke('start', s),
  mic: (pcm) => ipcRenderer.send('mic', pcm),
  configure: (c) => ipcRenderer.send('configure', c),
  micSettings: (i) => ipcRenderer.send('mic-settings', i),
  note: (t) => ipcRenderer.send('note', t),
  typed: (t) => ipcRenderer.send('typed', t),
  firstAudio: (d) => ipcRenderer.send('first-audio', d),
  playbackDone: (d) => ipcRenderer.send('playback-done', d),
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d)),
});

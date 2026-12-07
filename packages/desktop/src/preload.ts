import { contextBridge, ipcRenderer } from "electron";
import type { DesktopApi, RenderEvent } from "./api";

const api: DesktopApi = {
  pickRecording: () => ipcRenderer.invoke("pick-recording"),
  pickImages: () => ipcRenderer.invoke("pick-images"),
  pickGameplay: () => ipcRenderer.invoke("pick-gameplay"),
  analyze: (request) => ipcRenderer.invoke("analyze", request),
  preview: (path, intro) => ipcRenderer.invoke("preview", path, intro),
  render: (plan, path, intro) =>
    ipcRenderer.invoke("render", plan, path, intro),
  onRender: (listener) => {
    const handler = (_: unknown, event: RenderEvent) => listener(event);
    ipcRenderer.on("render-event", handler);
    return () => ipcRenderer.removeListener("render-event", handler);
  },
  reveal: (path) => ipcRenderer.invoke("reveal", path),
  libraryList: () => ipcRenderer.invoke("library-list"),
  libraryAdd: (kind) => ipcRenderer.invoke("library-add", kind),
  libraryUpdate: (id, change) =>
    ipcRenderer.invoke("library-update", id, change),
  libraryRemove: (id) => ipcRenderer.invoke("library-remove", id),
};
contextBridge.exposeInMainWorld("clipvero", api);

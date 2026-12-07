import { contextBridge, ipcRenderer } from "electron";
import type { DesktopApi, RenderEvent } from "./api";

const api: DesktopApi = {
  pickRecording: () => ipcRenderer.invoke("pick-recording"),
  pickImages: () => ipcRenderer.invoke("pick-images"),
  analyze: (request) => ipcRenderer.invoke("analyze", request),
  preview: (path, images) => ipcRenderer.invoke("preview", path, images),
  render: (plan, path, images) =>
    ipcRenderer.invoke("render", plan, path, images),
  onRender: (listener) => {
    const handler = (_: unknown, event: RenderEvent) => listener(event);
    ipcRenderer.on("render-event", handler);
    return () => ipcRenderer.removeListener("render-event", handler);
  },
  reveal: (path) => ipcRenderer.invoke("reveal", path),
};
contextBridge.exposeInMainWorld("clipvero", api);

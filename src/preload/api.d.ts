import type { EchoBridge } from "../shared/ipc";

declare global {
  interface Window {
    echo: EchoBridge;
  }
}

export {};

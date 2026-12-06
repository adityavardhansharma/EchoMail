// The mail window.
import { mount } from "./mount";
import { App } from "./App";

if (import.meta.env.DEV) {
  const { installDevBridge } = await import("./lib/devBridge");
  installDevBridge();
}

mount(<App />);

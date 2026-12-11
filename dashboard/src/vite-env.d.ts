/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SOURCE?: string;
  readonly VITE_ROSBRIDGE_URL?: string;
  readonly VITE_GO2RTC_URL?: string;
  readonly VITE_GO2RTC_STREAM?: string;
  readonly VITE_WHEP_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

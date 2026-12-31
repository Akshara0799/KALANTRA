/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_TANTRA_GATEWAY_URL?: string;
  /** Only when the gateway runs with TANTRA_GATEWAY_TOKEN. */
  readonly VITE_TANTRA_GATEWAY_TOKEN?: string;
  /** Kalantra Studio (backend-ts), e.g. http://127.0.0.1:8000: turns on sign-in in the panel. */
  readonly VITE_TANTRA_BACKEND_URL?: string;
}

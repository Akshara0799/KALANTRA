/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_TANTRA_GATEWAY_URL?: string;
  /** Only when the gateway runs with TANTRA_GATEWAY_TOKEN. */
  readonly VITE_TANTRA_GATEWAY_TOKEN?: string;
}

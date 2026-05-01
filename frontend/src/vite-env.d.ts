/// <reference types="vite/client" />

import type { EIP1193Provider } from "viem";

type WalletEventHandler = (value: unknown) => void;

declare global {
  interface Window {
    ethereum?: EIP1193Provider & {
      on?: (event: string, handler: WalletEventHandler) => void;
      removeListener?: (event: string, handler: WalletEventHandler) => void;
    };
  }
}

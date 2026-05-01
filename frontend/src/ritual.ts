import { defineChain, getAddress, parseAbi, type Address } from "viem";

export const ritualChain = defineChain({
  id: 1979,
  name: "Ritual",
  nativeCurrency: { name: "RITUAL", symbol: "RITUAL", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.ritualfoundation.org"] },
  },
  blockExplorers: {
    default: {
      name: "Ritual Explorer",
      url: "https://explorer.ritualfoundation.org",
    },
  },
});

export const CONTRACT_ADDRESS = getAddress(
  import.meta.env.VITE_CONTRACT_ADDRESS ?? "0x74B7713517009523b3f1AFd1F378Ac7Ef77B5E6a",
) as Address;

export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL ?? "http://localhost:3001";

export const microTapAbi = parseAbi([
  "function tap() external",
  "function claimStarterGas() external",
  "function canPlay(address player) external view returns (bool)",
  "function nextPlayAt(address player) external view returns (uint256)",
  "function canClaimStarterGas(address user) external view returns (bool)",
  "function nextStarterGasClaimAt(address user) external view returns (uint256)",
  "function treasuryBalance() external view returns (uint256)",
  "function lastPlayedAt(address player) external view returns (uint256)",
  "function lastStarterGasClaimedAt(address user) external view returns (uint256)",
  "function COOLDOWN() external view returns (uint256)",
  "function STARTER_GAS() external view returns (uint256)",
  "function STARTER_GAS_COOLDOWN() external view returns (uint256)",
  "event Tapped(address indexed player, uint256 reward, uint256 roll, uint256 nextPlayAt)",
  "event StarterGasClaimed(address indexed user, uint256 amount, uint256 nextClaimAt)",
]);

export const explorerTx = (hash: string) =>
  `${ritualChain.blockExplorers.default.url}/tx/${hash}`;

export const explorerAddress = (address: string) =>
  `${ritualChain.blockExplorers.default.url}/address/${address}`;

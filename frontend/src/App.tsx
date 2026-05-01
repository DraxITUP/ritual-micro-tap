import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  decodeEventLog,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseEther,
  type Address,
  type Hash,
} from "viem";
import {
  BACKEND_URL,
  CONTRACT_ADDRESS,
  explorerAddress,
  explorerTx,
  microTapAbi,
  ritualChain,
} from "./ritual";

type TxStatus = "idle" | "connecting" | "switching" | "pending" | "success" | "error";

type TapResult = {
  reward: bigint;
  roll: bigint;
  nextPlayAt: bigint;
};

type WheelSegment = "tiny" | "small" | "miss";

type DripResponse = {
  success: boolean;
  txHash?: Hash;
  nextClaimAt?: number;
  error?: string | null;
};

const DONATION_AMOUNTS = ["0.1", "0.25", "0.5", "1"] as const;

const publicClient = createPublicClient({
  chain: ritualChain,
  transport: http(ritualChain.rpcUrls.default.http[0]),
});

function shortAddress(address?: string) {
  if (!address) return "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function formatRitual(value?: bigint) {
  if (value === undefined) return "0";
  const formatted = Number(formatEther(value));
  return formatted.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 6,
  });
}

function rewardLabel(reward?: bigint) {
  if (reward === 2_000_000_000_000_000n) return "Tiny win: 0.002 RITUAL";
  if (reward === 6_000_000_000_000_000n) return "Small win: 0.006 RITUAL";
  if (reward === 0n) return "No reward this tap";
  return "";
}

function resultSegment(reward?: bigint): WheelSegment | undefined {
  if (reward === 2_000_000_000_000_000n) return "tiny";
  if (reward === 6_000_000_000_000_000n) return "small";
  if (reward === 0n) return "miss";
  return undefined;
}

function normalizeTimestamp(ts: bigint | number): number {
  const n = Number(ts);
  return n > 1e12 ? Math.floor(n / 1000) : n;
}

function getRemainingSeconds(nextTimestamp: bigint | number): number {
  const nextSec = normalizeTimestamp(nextTimestamp);
  const nowSec = Math.floor(Date.now() / 1000);
  return Math.max(0, nextSec - nowSec);
}

function formatCountdown(seconds: number): string {
  if (seconds <= 0) return "Ready";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

async function ensureRitualChain() {
  if (!window.ethereum) throw new Error("No injected wallet found.");
  const chainIdHex = `0x${ritualChain.id.toString(16)}`;

  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: chainIdHex }],
    });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code !== 4902) throw error;

    await window.ethereum.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: chainIdHex,
          chainName: ritualChain.name,
          nativeCurrency: ritualChain.nativeCurrency,
          rpcUrls: ritualChain.rpcUrls.default.http,
          blockExplorerUrls: [ritualChain.blockExplorers.default.url],
        },
      ],
    });
  }
}

export default function App() {
  const [address, setAddress] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [userBalance, setUserBalance] = useState<bigint>();
  const [treasuryBalance, setTreasuryBalance] = useState<bigint>();
  const [canPlay, setCanPlay] = useState(false);
  const [nextPlayAt, setNextPlayAt] = useState<bigint>();
  const [canClaimStarterGas, setCanClaimStarterGas] = useState(false);
  const [nextStarterGasClaimAt, setNextStarterGasClaimAt] = useState<bigint>();
  const [nowTick, setNowTick] = useState(() => Math.floor(Date.now() / 1000));
  const [status, setStatus] = useState<TxStatus>("idle");
  const [pendingLabel, setPendingLabel] = useState("");
  const [error, setError] = useState("");
  const [latestTx, setLatestTx] = useState<Hash>();
  const [tapResult, setTapResult] = useState<TapResult>();
  const [message, setMessage] = useState("");
  const [firstGasAddress, setFirstGasAddress] = useState("");
  const [firstGasStatus, setFirstGasStatus] = useState<TxStatus>("idle");
  const [firstGasError, setFirstGasError] = useState("");
  const [firstGasTx, setFirstGasTx] = useState<Hash>();
  const [firstGasNextClaimAt, setFirstGasNextClaimAt] = useState<number>();

  const isCorrectChain = chainId === ritualChain.id;
  const isBusy = status === "pending" || status === "connecting" || status === "switching";
  const hasTapCooldownRead = nextPlayAt !== undefined;
  const nowSec = nowTick;
  const remainingTapSeconds = nextPlayAt === undefined ? 0 : getRemainingSeconds(nextPlayAt);
  const remainingStarterGasSeconds =
    nextStarterGasClaimAt === undefined ? 0 : getRemainingSeconds(nextStarterGasClaimAt);
  const tapCountdownReady = remainingTapSeconds <= 0;
  const starterGasReady = remainingStarterGasSeconds <= 0;
  const canSpin = canPlay || (hasTapCooldownRead && tapCountdownReady);
  const canClaimStarter = canClaimStarterGas && starterGasReady;
  const wheelSegment = resultSegment(tapResult?.reward);
  const tapReadyText = canSpin ? "Spin ready" : `Tap cooldown ${formatCountdown(remainingTapSeconds)}`;
  const starterReadyText = starterGasReady
    ? "Starter gas ready"
    : `Starter gas cooldown ${formatCountdown(remainingStarterGasSeconds)}`;
  const firstGasCooldownText =
    firstGasNextClaimAt && firstGasNextClaimAt > nowSec
      ? `Backend faucet cooldown ${formatCountdown(getRemainingSeconds(firstGasNextClaimAt))}`
      : "";

  const walletClient = useMemo(() => {
    if (!window.ethereum) return undefined;
    return createWalletClient({
      chain: ritualChain,
      transport: custom(window.ethereum),
    });
  }, [address, chainId]);

  const refresh = useCallback(async (account = address) => {
    if (!account) return;

    const [balance, treasury, ready, nextTap, starterReady, nextStarter] = await Promise.all([
      publicClient.getBalance({ address: account }),
      publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "treasuryBalance",
      }),
      publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "canPlay",
        args: [account],
      }),
      publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "nextPlayAt",
        args: [account],
      }),
      publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "canClaimStarterGas",
        args: [account],
      }),
      publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "nextStarterGasClaimAt",
        args: [account],
      }),
    ]);

    setUserBalance(balance);
    setTreasuryBalance(treasury);
    setCanPlay(ready);
    setNextPlayAt(nextTap);
    setCanClaimStarterGas(starterReady);
    setNextStarterGasClaimAt(nextStarter);
  }, [address]);

  const connect = useCallback(async () => {
    if (!window.ethereum) {
      setError("Install a browser wallet to use Ritual Micro Tap.");
      setStatus("error");
      return;
    }

    try {
      setStatus("connecting");
      setError("");
      const accounts = (await window.ethereum.request({
        method: "eth_requestAccounts",
      })) as Address[];
      const currentChain = Number(await window.ethereum.request({ method: "eth_chainId" }));

      setAddress(accounts[0]);
      setChainId(currentChain);
      setStatus("idle");
      await refresh(accounts[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Wallet connection failed.");
      setStatus("error");
    }
  }, [refresh]);

  const switchChain = useCallback(async () => {
    try {
      setStatus("switching");
      setError("");
      await ensureRitualChain();
      setChainId(ritualChain.id);
      setStatus("idle");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not switch to Ritual Chain.");
      setStatus("error");
    }
  }, [refresh]);

  const tap = useCallback(async () => {
    if (!walletClient || !address) return;

    try {
      setStatus("pending");
      setPendingLabel("Spinning...");
      setError("");
      setMessage("");
      setTapResult(undefined);

      const hash = await walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "tap",
        account: address,
        chain: ritualChain,
      });

      setLatestTx(hash);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });

      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== CONTRACT_ADDRESS.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({
            abi: microTapAbi,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "Tapped") {
            setTapResult({
              reward: decoded.args.reward,
              roll: decoded.args.roll,
              nextPlayAt: decoded.args.nextPlayAt,
            });
          }
        } catch {
          // Ignore unrelated logs from the transaction receipt.
        }
      }

      setStatus("success");
      setPendingLabel("");
      await refresh(address);
    } catch (err) {
      setPendingLabel("");
      setError(err instanceof Error ? err.message : "Tap transaction failed.");
      setStatus("error");
    }
  }, [address, refresh, walletClient]);

  const claimStarterGas = useCallback(async () => {
    if (!walletClient || !address) return;

    try {
      setStatus("pending");
      setPendingLabel("Claiming starter gas...");
      setError("");
      setMessage("");

      const hash = await walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: microTapAbi,
        functionName: "claimStarterGas",
        account: address,
        chain: ritualChain,
      });

      setLatestTx(hash);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });

      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== CONTRACT_ADDRESS.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({
            abi: microTapAbi,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "StarterGasClaimed") {
            setMessage(`Starter gas claimed: ${formatRitual(decoded.args.amount)} RITUAL`);
          }
        } catch {
          // Ignore unrelated logs from the transaction receipt.
        }
      }

      setStatus("success");
      setPendingLabel("");
      await refresh(address);
    } catch (err) {
      setPendingLabel("");
      setError(err instanceof Error ? err.message : "Starter gas claim failed.");
      setStatus("error");
    }
  }, [address, refresh, walletClient]);

  const donate = useCallback(async (amount: string) => {
    if (!walletClient || !address) return;

    try {
      setStatus("pending");
      setPendingLabel(`Donating ${amount} RITUAL...`);
      setError("");
      setMessage("");

      const hash = await walletClient.sendTransaction({
        account: address,
        chain: ritualChain,
        to: CONTRACT_ADDRESS,
        value: parseEther(amount),
      });

      setLatestTx(hash);
      await publicClient.waitForTransactionReceipt({ hash });
      setMessage(`Donated ${amount} RITUAL to the community treasury.`);
      setStatus("success");
      setPendingLabel("");
      await refresh(address);
    } catch (err) {
      setPendingLabel("");
      setError(err instanceof Error ? err.message : "Donation failed.");
      setStatus("error");
    }
  }, [address, refresh, walletClient]);

  const useConnectedAddressForFirstGas = useCallback(() => {
    if (address) setFirstGasAddress(address);
  }, [address]);

  const requestFirstGas = useCallback(async () => {
    setFirstGasError("");
    setMessage("");
    setFirstGasTx(undefined);

    if (!isAddress(firstGasAddress)) {
      setFirstGasStatus("error");
      setFirstGasError("Enter a valid 0x wallet address.");
      return;
    }

    try {
      setFirstGasStatus("pending");
      const normalizedAddress = getAddress(firstGasAddress);
      const response = await fetch(`${BACKEND_URL}/api/request-drip`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: normalizedAddress }),
      });

      const data = (await response.json()) as DripResponse;
      if (!response.ok || !data.success) {
        if (data.nextClaimAt) setFirstGasNextClaimAt(data.nextClaimAt);
        throw new Error(data.error ?? "Starter gas request failed.");
      }

      setFirstGasTx(data.txHash);
      setFirstGasNextClaimAt(data.nextClaimAt);
      setFirstGasStatus("success");
      setMessage("Backend starter gas drip sent.");
      if (address) await refresh(address);
    } catch (err) {
      setFirstGasStatus("error");
      setFirstGasError(err instanceof Error ? err.message : "Starter gas request failed.");
    }
  }, [address, firstGasAddress, refresh]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!address) return;
    const id = window.setInterval(() => refresh(address).catch(() => undefined), 10_000);
    return () => window.clearInterval(id);
  }, [address, refresh]);

  useEffect(() => {
    if (!window.ethereum) return;

    const handleAccounts = (accounts: unknown) => {
      const next = (accounts as Address[])[0];
      setAddress(next);
      if (next) refresh(next).catch(() => undefined);
    };
    const handleChain = (nextChainId: unknown) => {
      setChainId(Number(nextChainId));
    };

    window.ethereum.on?.("accountsChanged", handleAccounts);
    window.ethereum.on?.("chainChanged", handleChain);

    return () => {
      window.ethereum?.removeListener?.("accountsChanged", handleAccounts);
      window.ethereum?.removeListener?.("chainChanged", handleChain);
    };
  }, [refresh]);

  useEffect(() => {
    const tapDue = nextPlayAt !== undefined && !canPlay && remainingTapSeconds <= 0;
    const starterDue =
      nextStarterGasClaimAt !== undefined && !canClaimStarterGas && remainingStarterGasSeconds <= 0;

    if (address && (tapDue || starterDue)) {
      refresh(address).catch(() => undefined);
    }
  }, [
    address,
    canClaimStarterGas,
    canPlay,
    nextPlayAt,
    nextStarterGasClaimAt,
    remainingStarterGasSeconds,
    remainingTapSeconds,
    refresh,
  ]);

  useEffect(() => {
    console.log({
      nowSec,
      nextPlayAt: nextPlayAt === undefined ? 0 : normalizeTimestamp(nextPlayAt),
      remainingTapSeconds,
      nextStarterGasClaimAt:
        nextStarterGasClaimAt === undefined ? 0 : normalizeTimestamp(nextStarterGasClaimAt),
      remainingStarterGasSeconds,
    });
  }, [nextPlayAt, nextStarterGasClaimAt, nowSec, remainingTapSeconds, remainingStarterGasSeconds]);

  return (
    <main className="app-shell">
      <section className="hero">
        <div>
          <p className="eyebrow">Ritual Chain community faucet</p>
          <h1>Ritual Micro Tap v2</h1>
          <p className="lede">
            Claim starter gas every 48 hours, tap every 12 hours, and donate native
            RITUAL to refill the community treasury.
          </p>
        </div>

        <div className="wallet-panel">
          {!address ? (
            <button className="primary-button" onClick={connect} disabled={status === "connecting"}>
              {status === "connecting" ? "Connecting..." : "Connect Wallet"}
            </button>
          ) : (
            <>
              <div className="data-row">
                <span>Wallet</span>
                <strong>{shortAddress(address)}</strong>
              </div>
              {!isCorrectChain ? (
                <button className="secondary-button" onClick={switchChain} disabled={status === "switching"}>
                  {status === "switching" ? "Switching..." : "Switch to Ritual"}
                </button>
              ) : (
                <span className="chain-pill">Ritual connected</span>
              )}
            </>
          )}
        </div>
      </section>

      <section className="grid">
        <article className="tap-card">
          <div
            className={[
              "wheel",
              status === "pending" && pendingLabel === "Spinning..." ? "spinning" : "",
              wheelSegment ? `landed-${wheelSegment}` : "",
            ].filter(Boolean).join(" ")}
            aria-label="Reward wheel"
          >
            <div className="wheel-segment segment-tiny">
              <span>you got this bro</span>
            </div>
            <div className="wheel-segment segment-small">
              <span>banger</span>
            </div>
            <div className="wheel-segment segment-miss">
              <span>woopsy</span>
            </div>
            <div className="wheel-hub">RITUAL</div>
          </div>
          <div className="wheel-pointer" aria-hidden="true" />
          <p className={canSpin ? "status ready" : "status waiting"}>{tapReadyText}</p>
          <button
            className="tap-button"
            onClick={tap}
            disabled={!address || !isCorrectChain || !canSpin || isBusy}
          >
            {pendingLabel || "Spin"}
          </button>
          {tapResult && (
            <div className="result" role="status">
              <strong>{rewardLabel(tapResult.reward)}</strong>
              <span>Roll {tapResult.roll.toString()}</span>
            </div>
          )}
          {message && <p className="message">{message}</p>}
          {error && <p className="error">{error}</p>}
          {latestTx && (
            <a href={explorerTx(latestTx)} target="_blank" rel="noreferrer" className="tx-link">
              View latest transaction
            </a>
          )}
        </article>

        <aside className="stats-card">
          <h2>Live Stats</h2>
          <div className="stat">
            <span>Your balance</span>
            <strong>{formatRitual(userBalance)} RITUAL</strong>
          </div>
          <div className="stat">
            <span>Contract treasury</span>
            <strong>{formatRitual(treasuryBalance)} RITUAL</strong>
          </div>
          <div className="stat">
            <span>Tap cooldown</span>
            <strong>{formatCountdown(remainingTapSeconds)}</strong>
          </div>
          <div className="stat">
            <span>Starter gas cooldown</span>
            <strong>{formatCountdown(remainingStarterGasSeconds)}</strong>
          </div>
          <a href={explorerAddress(CONTRACT_ADDRESS)} target="_blank" rel="noreferrer" className="contract-link">
            Contract {shortAddress(CONTRACT_ADDRESS)}
          </a>
        </aside>
      </section>

      <section className="actions-grid">
        <article className="action-card first-gas-card">
          <h2>Need first gas?</h2>
          <p>
            Paste a wallet address with 0 RITUAL and the backend faucet will send
            0.0005 RITUAL from a burner wallet. Each address can request once every
            48 hours.
          </p>
          <div className="first-gas-form">
            <input
              value={firstGasAddress}
              onChange={(event) => setFirstGasAddress(event.target.value)}
              placeholder="0x..."
              aria-label="Starter gas wallet address"
            />
            <button
              className="ghost-button"
              onClick={useConnectedAddressForFirstGas}
              disabled={!address || firstGasStatus === "pending"}
            >
              Use connected
            </button>
          </div>
          <button
            className="primary-button wide"
            onClick={requestFirstGas}
            disabled={firstGasStatus === "pending"}
          >
            {firstGasStatus === "pending" ? "Requesting..." : "Request starter gas"}
          </button>
          {firstGasCooldownText && <p className="status waiting">{firstGasCooldownText}</p>}
          {firstGasError && <p className="error">{firstGasError}</p>}
          {firstGasTx && (
            <a href={explorerTx(firstGasTx)} target="_blank" rel="noreferrer" className="tx-link">
              View starter gas transaction
            </a>
          )}
        </article>

        <article className="action-card">
          <h2>Get starter gas</h2>
          <p>Claim 0.0005 RITUAL every 48 hours when the treasury has enough balance.</p>
          <p className={canClaimStarter ? "status ready" : "status waiting"}>{starterReadyText}</p>
          <button
            className="primary-button wide"
            onClick={claimStarterGas}
            disabled={!address || !isCorrectChain || !canClaimStarter || isBusy}
          >
            Get starter gas
          </button>
        </article>

        <article className="action-card">
          <h2>Donate to treasury</h2>
          <p>Donations go directly to the contract and refill rewards for the community.</p>
          <div className="donation-grid">
            {DONATION_AMOUNTS.map((amount) => (
              <button
                key={amount}
                className="donation-button"
                onClick={() => donate(amount)}
                disabled={!address || !isCorrectChain || isBusy}
              >
                {amount} RITUAL
              </button>
            ))}
          </div>
        </article>
      </section>
    </main>
  );
}

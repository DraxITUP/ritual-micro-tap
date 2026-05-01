import "dotenv/config";
import express from "express";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  isAddress,
  parseEther,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3001);
const RITUAL_RPC_URL = process.env.RITUAL_RPC_URL ?? "https://rpc.ritualfoundation.org";
const FAUCET_PRIVATE_KEY = process.env.FAUCET_PRIVATE_KEY;

const DRIP_AMOUNT = parseEther("0.0005");
const COOLDOWN_SECONDS = 48 * 60 * 60;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 12;

const dataDir = path.resolve(__dirname, "../data");
const cooldownFile = path.join(dataDir, "cooldowns.json");

if (!FAUCET_PRIVATE_KEY) {
  throw new Error("Missing FAUCET_PRIVATE_KEY in backend/.env");
}

const ritualChain = defineChain({
  id: 1979,
  name: "Ritual",
  nativeCurrency: { name: "RITUAL", symbol: "RITUAL", decimals: 18 },
  rpcUrls: {
    default: { http: [RITUAL_RPC_URL] },
  },
});

const faucetAccount = privateKeyToAccount(FAUCET_PRIVATE_KEY);
const publicClient = createPublicClient({
  chain: ritualChain,
  transport: http(RITUAL_RPC_URL),
});
const walletClient = createWalletClient({
  account: faucetAccount,
  chain: ritualChain,
  transport: http(RITUAL_RPC_URL),
});

const app = express();
const ipBuckets = new Map();
let sendQueue = Promise.resolve();

app.use(express.json({ limit: "16kb" }));
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.use((req, res, next) => {
  const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
  const now = Date.now();
  const bucket = ipBuckets.get(ip) ?? { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };

  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + RATE_LIMIT_WINDOW_MS;
  }

  bucket.count += 1;
  ipBuckets.set(ip, bucket);

  if (bucket.count > RATE_LIMIT_MAX_REQUESTS) {
    res.status(429).json({
      success: false,
      error: "Too many requests. Try again in a minute.",
    });
    return;
  }

  next();
});

async function readCooldowns() {
  try {
    const raw = await fs.readFile(cooldownFile, "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeCooldowns(cooldowns) {
  await fs.mkdir(dataDir, { recursive: true });
  const tmp = `${cooldownFile}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(cooldowns, null, 2)}\n`);
  await fs.rename(tmp, cooldownFile);
}

function enqueueSend(task) {
  const next = sendQueue.then(task, task);
  sendQueue = next.catch(() => undefined);
  return next;
}

app.get("/health", (_req, res) => {
  res.json({
    success: true,
    chainId: ritualChain.id,
    faucet: faucetAccount.address,
  });
});

app.post("/api/request-drip", async (req, res) => {
  const inputAddress = req.body?.address;

  if (typeof inputAddress !== "string" || !isAddress(inputAddress)) {
    res.status(400).json({
      success: false,
      error: "Invalid address.",
    });
    return;
  }

  const address = getAddress(inputAddress);
  const key = address.toLowerCase();
  const now = Math.floor(Date.now() / 1000);

  try {
    const result = await enqueueSend(async () => {
      const cooldowns = await readCooldowns();
      const nextClaimAt = Number(cooldowns[key] ?? 0);

      if (nextClaimAt > now) {
        return {
          status: 429,
          body: {
            success: false,
            nextClaimAt,
            error: "Address is still in cooldown.",
          },
        };
      }

      const faucetBalance = await publicClient.getBalance({ address: faucetAccount.address });
      if (faucetBalance < DRIP_AMOUNT) {
        return {
          status: 503,
          body: {
            success: false,
            error: "Faucet wallet is empty. Try again later.",
          },
        };
      }

      const txHash = await walletClient.sendTransaction({
        to: address,
        value: DRIP_AMOUNT,
      });

      const updatedNextClaimAt = now + COOLDOWN_SECONDS;
      cooldowns[key] = updatedNextClaimAt;
      await writeCooldowns(cooldowns);

      return {
        status: 200,
        body: {
          success: true,
          txHash,
          nextClaimAt: updatedNextClaimAt,
          error: null,
        },
      };
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    console.error("request-drip failed", error);
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : "Faucet request failed.",
    });
  }
});

app.listen(PORT, () => {
  console.log(`Ritual Micro Tap faucet backend listening on http://localhost:${PORT}`);
  console.log(`Faucet wallet: ${faucetAccount.address}`);
});

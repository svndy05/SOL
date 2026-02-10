import { NextResponse } from "next/server";
import { rpc } from "@/lib/solana";
import { address } from "@solana/kit";
import bs58 from "bs58";

const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PROGRAM = address(
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mint = searchParams.get("mint");

  if (!mint) {
    return NextResponse.json(
      { error: "Mint address is required" },
      { status: 400 },
    );
  }

  try {
    // Fetch mint supply and token accounts in parallel
    const [totalSupply, splAccounts, token2022Accounts] = await Promise.all([
      fetchMintSupply(mint),
      fetchSplTokenAccounts(mint),
      fetchToken2022Accounts(mint),
    ]);

    const allAccounts = [...splAccounts, ...token2022Accounts];

    if (allAccounts.length === 0) {
      return NextResponse.json({
        mint,
        totalSupply: totalSupply.toString(),
        holders: [],
        totalHolders: 0,
      });
    }

    // Parse token account data to extract holder + amount
    // Token Account base layout (first 72 bytes are the same for both programs):
    //   0-32:   mint (32 bytes)
    //  32-64:   owner (32 bytes)
    //  64-72:   amount (u64, 8 bytes, little-endian)
    const holders = allAccounts
      .map((account) => {
        try {
          const data = Buffer.from(
            (account.account.data as unknown as [string, string])[0],
            "base64",
          );
          if (data.length < 72) return null;
          const ownerBytes = data.slice(32, 64);
          const owner = bs58.encode(ownerBytes);
          const amount = data.readBigUInt64LE(64);
          return { owner, amount };
        } catch {
          return null;
        }
      })
      .filter(
        (h): h is { owner: string; amount: bigint } =>
          h !== null && h.amount > BigInt(0),
      )
      .sort((a, b) => {
        const diff = b.amount - a.amount;
        return diff > BigInt(0) ? 1 : diff < BigInt(0) ? -1 : 0;
      });

    // Use real mint supply for percentage calculation
    // Fallback to sum of holders if mint supply fetch failed
    const supplyForCalc =
      totalSupply > BigInt(0)
        ? totalSupply
        : holders.reduce((sum, h) => sum + h.amount, BigInt(0));

    return NextResponse.json({
      mint,
      totalSupply: supplyForCalc.toString(),
      holders: holders.slice(0, 200).map((h) => ({
        owner: h.owner,
        amount: h.amount.toString(),
        percentage:
          supplyForCalc > BigInt(0)
            ? Number((h.amount * BigInt(10000)) / supplyForCalc) / 100
            : 0,
      })),
      totalHolders: holders.length,
    });
  } catch (error) {
    console.error("Error fetching token holders:", error);
    return NextResponse.json(
      { error: "Failed to fetch token holders" },
      { status: 500 },
    );
  }
}

// Fetch the real total supply from the mint account
// Mint layout: 0-4 mintAuthorityOption, 4-36 mintAuthority, 36-44 supply (u64 LE)
async function fetchMintSupply(mint: string): Promise<bigint> {
  try {
    const accountInfo = await rpc
      .getAccountInfo(address(mint), { encoding: "base64" as const })
      .send();
    if (!accountInfo.value) return BigInt(0);
    const data = Buffer.from(
      (accountInfo.value.data as unknown as [string, string])[0],
      "base64",
    );
    if (data.length < 44) return BigInt(0);
    return data.readBigUInt64LE(36);
  } catch {
    return BigInt(0);
  }
}

// Classic SPL Token: accounts are always exactly 165 bytes
async function fetchSplTokenAccounts(mint: string) {
  try {
    return await rpc
      .getProgramAccounts(TOKEN_PROGRAM, {
        encoding: "base64" as const,
        filters: [
          { dataSize: BigInt(165) },
          {
            memcmp: {
              offset: BigInt(0),
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              bytes: mint as any,
              encoding: "base58" as const,
            },
          },
        ],
      })
      .send();
  } catch {
    return [];
  }
}

// Token-2022: accounts can be >165 bytes due to extensions, so no dataSize filter
async function fetchToken2022Accounts(mint: string) {
  try {
    return await rpc
      .getProgramAccounts(TOKEN_2022_PROGRAM, {
        encoding: "base64" as const,
        filters: [
          {
            memcmp: {
              offset: BigInt(0),
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              bytes: mint as any,
              encoding: "base58" as const,
            },
          },
        ],
      })
      .send();
  } catch {
    return [];
  }
}

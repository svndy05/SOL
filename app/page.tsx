"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveKeyPair } from "@/lib/indexedDb";

export default function Home() {
  const [isGenerating, setIsGenerating] = useState(false);
  const router = useRouter();

  const generateWallet = async () => {
    setIsGenerating(true);
    try {
      const keyPair = await crypto.subtle.generateKey(
        { name: "Ed25519" },
        true,
        ["sign", "verify"],
      );

      await saveKeyPair(keyPair);

      router.push("/dashboard");
    } catch (error) {
      console.error("Failed to generate wallet:", error);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-black font-sans">
      {/* Background gradient effects */}
      {/* <div className="absolute inset-0 overflow-hidden">
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-blue-500/20 rounded-full blur-3xl animate-pulse" />
        <div className="absolute bottom-1/4 right-1/4 w-80 h-80 bg-cyan-500/20 rounded-full blur-3xl animate-pulse delay-1000" />
      </div> */}

      <main className="relative z-10 flex flex-col items-center gap-12 px-8">
        {/* Title with neon effect */}
        <h1 className="text-5xl md:text-7xl font-bold text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 to-blue-500 drop-shadow-[0_0_25px_rgba(34,211,238,0.5)]">
          SolanaKit
        </h1>

        <p className="text-cyan-100/70 text-lg text-center max-w-md">
          Your gateway to the Solana blockchain
        </p>

        {/* Buttons container */}
        <div className="flex flex-col sm:flex-row gap-6">
          {/* Generate wallet button */}
          <button
            onClick={generateWallet}
            disabled={isGenerating}
            className="group relative px-8 py-4 bg-transparent border-2 border-cyan-400 rounded-lg text-cyan-400 font-semibold text-lg transition-all duration-300 hover:bg-cyan-400/10 hover:shadow-[0_0_30px_rgba(34,211,238,0.5)] hover:border-cyan-300 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <span className="relative z-10">
              {isGenerating ? "Generating..." : "Generate a wallet"}
            </span>
            <div className="absolute inset-0 rounded-lg bg-cyan-400/5 blur-sm group-hover:blur-md transition-all" />
          </button>

          {/* Connect wallet button */}
          <button className="group relative px-8 py-4 bg-gradient-to-r from-cyan-500 to-blue-600 rounded-lg text-white font-semibold text-lg transition-all duration-300 hover:shadow-[0_0_40px_rgba(34,211,238,0.6)] hover:scale-105">
            <span className="relative z-10">Connect a wallet</span>
            <div className="absolute inset-0 rounded-lg bg-gradient-to-r from-cyan-400 to-blue-500 opacity-0 group-hover:opacity-100 blur-xl transition-opacity" />
          </button>
        </div>

        {/* Decorative neon line */}
        <div className="w-64 h-0.5 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_20px_rgba(34,211,238,0.8)]" />
      </main>
    </div>
  );
}

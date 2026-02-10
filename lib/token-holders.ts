// Types pour l'analyse des holders.
// La logique est maintenant dans watch-detector.ts (validateTokenHoldersFromMap)
// et helius-api.ts (fetchAllBondingCurveData).

export type TokenHolder = {
  owner: string;
  amount: number;
  percentage: number;
};

export type HolderAnalysis = {
  holders: TokenHolder[];
  totalHolders: number;
  topHolderPct: number;
  top5HoldersPct: number;
  totalTxAnalyzed: number;
};

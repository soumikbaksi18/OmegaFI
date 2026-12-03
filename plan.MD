UHI11 Active Management & Curation : The 4 Hook Ideas Explained
Track goal: let curators and automated strategies actively manage and rebalance liquidity positions directly through hooks curated, professionally managed liquidity.
1. Vault & Token-Gated Hooks
What it means: Instead of each LP managing their own position, LPs deposit into a shared vault (or hold an access token) and pick from a list of approved ("whitelisted") strategies.
In simple terms: Like a menu of mutual funds. You don't pick stocks yourself; you pick a fund that someone approved.
What they want: A safe way for LPs to opt into managed strategies, where only vetted strategies are allowed.
What to build: A strategy registry hook. Strategies get approved (badge NFT, audit, or vote). LPs deposit into the vault and choose one. The hook blocks any strategy action that isn't on the approved list.
2. Curated LP Network Hooks
What it means: Pro managers run liquidity, and normal depositors "follow" them, like copy-trading.
In simple terms: eToro for LPing. Follow a skilled LP; they move your money for you.
What they want: A marketplace of managers that depositors can choose from.
Warning: The most crowded idea in UHI11. Cadra, LostWax, Hurdl, Skyline and Ukiyo are all building versions of it. Avoid.
3. Auto-Rebalancing Hooks
What it means: The hook moves your LP range automatically when a signal fires — from off-chain (an AI model, a CEX price) or an oracle (Chainlink, Pyth).
In simple terms: Autopilot. When price leaves your range, the hook moves your money back to where trading is happening.
What they want: Rebalancing driven by smart triggers, not manual clicks.
What to build: A rebalancing hook driven by signals with proofs. An off-chain AI agent sends signed "move the range now" signals; the hook accepts one only if it is fresh, within limits, and consistent with the pool's own price. Fits an AI/trading-bot background.
4. Performance & Strategy Hooks
What it means: Tools for curators: charge performance fees, backtest strategies, and move LPs from an old strategy to a new one without them withdrawing.
In simple terms: The business side of being a manager, getting paid, proving the strategy works, and upgrading it.
What they want: Infrastructure so curators can run like a real fund.
What to build: Strategy migration is the least covered piece. When a curator ships v2 of a strategy, LPs move over atomically, with shares preserved and a vote or timelock to protect them. Performance fees are already covered by other teams (Hurdl, Cadra); migration isn't.
Recommendation
Go with #3 (signed AI signals) or #4 (strategy migration) — both are less crowded, and #3 plays to AI and trading strengths. Strongest combo: AI-signal auto-rebalancing plus safe migration when the strategy upgrades.


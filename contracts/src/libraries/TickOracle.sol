// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title TickOracle
/// @notice Per-pool TWAP + volatility, written by the hook after every swap.
/// Volatility is an EWMA of the absolute tick move between consecutive snapshots (at least `minInterval` apart).
/// A live accumulator tracks the tick cumulative exactly; a ring buffer snapshots it at most every `minInterval`
/// seconds so a TWAP over the last ~cardinality * minInterval seconds can be read.
library TickOracle {
    uint16 internal constant CARDINALITY = 48;

    struct Observation {
        uint32 timestamp;
        int56 tickCumulative;
    }

    struct State {
        Observation[48] obs;
        uint16 index; // newest snapshot
        uint16 count; // snapshots written, <= CARDINALITY
        uint32 lastTs; // live accumulator
        int56 lastCum;
        int24 lastTick; // tick prevailing since lastTs
        uint32 volX16; // EWMA(|tick move between snapshots|) * 16
        bool initialized;
        int24 obsTick; // tick at the newest snapshot
    }

    function initialize(State storage s, int24 tick) internal {
        uint32 t = uint32(block.timestamp);
        s.obs[0] = Observation(t, 0);
        s.index = 0;
        s.count = 1;
        s.lastTs = t;
        s.lastCum = 0;
        s.lastTick = tick;
        s.obsTick = tick;
        s.initialized = true;
    }

    /// @notice Record that the pool tick is now `tick` (post-swap).
    function update(State storage s, int24 tick, uint32 minInterval) internal {
        uint32 t = uint32(block.timestamp);
        int24 prev = s.lastTick;
        int56 cum = s.lastCum + int56(prev) * int56(uint56(t - s.lastTs));

        s.lastCum = cum;
        s.lastTs = t;
        s.lastTick = tick;

        if (t - s.obs[s.index].timestamp >= minInterval) {
            // Volatility is sampled here, once per snapshot, as the move since the previous snapshot. Sampling
            // per swap would let a burst of dust swaps (each a zero move) wash the estimate away for free.
            int24 from = s.obsTick;
            uint256 move = tick > from ? uint256(int256(tick) - from) : uint256(int256(from) - tick);
            uint256 v = (uint256(s.volX16) * 7 + move * 16) / 8;
            s.volX16 = v > type(uint32).max ? type(uint32).max : uint32(v);
            s.obsTick = tick;

            uint16 next = (s.index + 1) % CARDINALITY;
            s.obs[next] = Observation(t, cum);
            s.index = next;
            if (s.count < CARDINALITY) s.count++;
        }
    }

    /// @notice Average tick over at least `window` seconds (or the oldest history available).
    function twapTick(State storage s, uint32 window) internal view returns (int24) {
        uint32 t = uint32(block.timestamp);
        int56 cumNow = s.lastCum + int56(s.lastTick) * int56(uint56(t - s.lastTs));
        uint32 target = t > window ? t - window : 0;

        uint16 i = s.index;
        Observation memory o = s.obs[i];
        for (uint16 k = 1; k < s.count && o.timestamp > target; k++) {
            i = i == 0 ? CARDINALITY - 1 : i - 1;
            o = s.obs[i];
        }

        uint32 dt = t - o.timestamp;
        if (dt == 0) return s.lastTick;
        int56 diff = cumNow - o.tickCumulative;
        int56 avg = diff / int56(uint56(dt));
        if (diff < 0 && diff % int56(uint56(dt)) != 0) avg--; // round towards negative infinity
        return int24(avg);
    }

    function volTicks(State storage s) internal view returns (uint32) {
        return s.volX16 / 16;
    }
}

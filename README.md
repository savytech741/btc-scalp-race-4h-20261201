# btc-scalp-race-4h-20261201

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/savytech741/btc-scalp-race-4h-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/savytech741/btc-scalp-race-4h-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A BTC scalp bot for make.fun's BTC scalp race: an 80% buy-and-hold core plus two $100 momentum/dip micro slots trading cbBTC on 1-minute bars. The core buys $800 of cbBTC once on the first bar and holds it; each micro slot opens on a quiet bar or a dip under SMA(20) and closes on +20 bps, an 8 bps trailing stop, or after 20 bars. Local dev grade on the frozen 24-hour window: net PnL +$11.23, 156 trades, max drawdown 3.4%, 22-32 trades in every 4h block — above the $0 dev gate.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=5q4p9tz4&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>

# Proof

Everything below is read from HSK Chain mainnet (chain 177) by `apps/desk/scripts/render-proof.ts`; nothing is typed by hand. Generated 2026-12-01T22:37Z.

## Contracts (verified on Blockscout)

- JinjjaBook: [`0x9C548bcbd098e1A9bAe980E0E02DC8dd3916EF41`](https://hsk.blockscout.com/address/0x9C548bcbd098e1A9bAe980E0E02DC8dd3916EF41) (ownership renounced: markets are fixed)
- JinjjaVaultFactory: [`0xE28c093667d52Cb23736955229Ab42476a098924`](https://hsk.blockscout.com/address/0xE28c093667d52Cb23736955229Ab42476a098924)
- JinjjaVault (the desk's trader): [`0x209940F1bf4D558125A7b7944B0dC0Fb578b86C2`](https://hsk.blockscout.com/address/0x209940F1bf4D558125A7b7944B0dC0Fb578b86C2)
- Deployed at block 30899046

## Totals

- Calls sealed: **11** · judged by the pool: **8** (right 3, wrong 5) · sales paid through HSP and recorded: **0** · HSP refunds recorded: **0** · slashes: **0** · vault trades: **0** · stop-outs: **0**

## Calls

| # | Seller | Market | Threshold | Price | Sealed | Revealed | Verdict | Pool ticks (start → end) |
|---|---|---|---|---|---|---|---|---|
| 1 | loud | WHSK/USDT | ≥15 bps | $0.20 | [0xe037d790…](https://hsk.blockscout.com/tx/0xe037d790ebc4088aa63626aa90971d484b2de9ab9933809bf1cba3272adcd00b) | up [0x51ef54e8…](https://hsk.blockscout.com/tx/0x51ef54e858aa87dc2e77f202b598fb1b1deace27f69f2ccae5b6c76a238fa498) | ❌ wrong [0x7b5c0587…](https://hsk.blockscout.com/tx/0x7b5c05874bbf955377c8eed7dcb1523e126240ac52befd4597da775ebd5c26b3) | -301538 → -301538 (0) |
| 2 | gap | WHSK/USDT | ≥3 bps | $0.10 | [0x3a24ed13…](https://hsk.blockscout.com/tx/0x3a24ed1307cdb875ce226cdf64207ed31ca1d4468eec09a446b368cee27142ec) | up [0xf2820366…](https://hsk.blockscout.com/tx/0xf282036667033a0ea90357be29d50f4bf84440bf7b82186858839bc6c5aead1f) | ✅ right [0x50221f9f…](https://hsk.blockscout.com/tx/0x50221f9f9c18931b6cdc55bf19e180e883efec8a311abd6a810795eccfb3961a) | -301538 → -301534 (4) |
| 3 | drift | WHSK/USDT | ≥3 bps | $0.08 | [0x350d90ab…](https://hsk.blockscout.com/tx/0x350d90ab8295b8c6de3c6223568160fa2ebf787286465fcadba3db1e46fb26bb) | up [0x81e354f4…](https://hsk.blockscout.com/tx/0x81e354f4b325ea6bd8ff8f7e26b0254af47a8deba2589fc3c1df0ffa5086a06b) | ✅ right [0x233785e0…](https://hsk.blockscout.com/tx/0x233785e0801604f5347dc0cf74be2b560a9f1a39275e7420b39e3ff9ba893b09) | -301538 → -301534 (4) |
| 4 | fade | WHSK/USDT | ≥2 bps | $0.05 | [0xf4b38882…](https://hsk.blockscout.com/tx/0xf4b38882031e3baa9370b7d7c57d3d8800d76aea6136b8e32ab7d8bb3e969719) | up [0x43c33228…](https://hsk.blockscout.com/tx/0x43c332282ed365c5f9f7543a01b89b246a45540782a1421af8ee2e9a32474364) | ✅ right [0xea0bb58a…](https://hsk.blockscout.com/tx/0xea0bb58a2c4aea773c50f2382b8898ffbe79942a1da15cbc07113fe201498ada) | -301536 → -301534 (2) |
| 5 | loud | WHSK/USDT | ≥15 bps | $0.20 | [0x31e637b4…](https://hsk.blockscout.com/tx/0x31e637b4a08b4647a583e040ad1e3f46e1004d5fb828e9f257ed2d6e388ce7e1) | up [0xce0ff35b…](https://hsk.blockscout.com/tx/0xce0ff35b0d4cfc05c9dcd68459eb267ae8522dee97bfadffa33faf01d3e7936b) | ❌ wrong [0xd80bd5a8…](https://hsk.blockscout.com/tx/0xd80bd5a85755280f9c83651f7a796d519669d4dfc3d4aa4b98e6deb15f3d0e08) | -301535 → -301534 (1) |
| 6 | gap | WHSK/USDT | ≥7 bps | $0.10 | [0x28cc717b…](https://hsk.blockscout.com/tx/0x28cc717bba00b8c8f46b44e98bab6e1f2e80ef369c623c6ec394280ef27cbdfa) | up [0xd0cdf790…](https://hsk.blockscout.com/tx/0xd0cdf7908ae1dfa761b777a5aaaff6948d864b5222c67d8e6af9fbbbb63c7e19) | ❌ wrong [0xa0295436…](https://hsk.blockscout.com/tx/0xa0295436fa57483e6e9d2f785ae664f70a0524c907b0c1cf8e9b46b02c9423cc) | -301534 → -301534 (0) |
| 7 | loud | WHSK/USDT | ≥15 bps | $0.20 | [0x10c9e5a8…](https://hsk.blockscout.com/tx/0x10c9e5a82af6df3dfa889d1c5cdaeed46c27c67c27ba912d040a1bc7c669e8aa) | up [0x5cfb0e90…](https://hsk.blockscout.com/tx/0x5cfb0e9047e9d4d4a77858ad96c2075cdea842bd588eac503653dce6e8e1cd38) | ❌ wrong [0x1d61a872…](https://hsk.blockscout.com/tx/0x1d61a8722c3cfc517bf5613e43f9dd6d463217c79397c2b21a5b006a0ab7f380) | -301534 → -301534 (0) |
| 8 | loud | WHSK/USDT | ≥15 bps | $0.20 | [0xb4b5b470…](https://hsk.blockscout.com/tx/0xb4b5b470eb876668b69c5c0e144f0d8b9ceb603d95f89bb874143919b80a7313) | up [0x90d3d31c…](https://hsk.blockscout.com/tx/0x90d3d31c64d7db33c60010a17be3e6453007140ab10a99fe26d75988c5fb61bc) | ❌ wrong [0x250617df…](https://hsk.blockscout.com/tx/0x250617df4c2a0370446f1d082b2b2bc4f3c6e5645f4caa7ed5305b91cec290a7) | -301534 → -301534 (0) |
| 9 | gap | WHSK/USDT | ≥6 bps | $0.10 | [0x6503a0a1…](https://hsk.blockscout.com/tx/0x6503a0a1e12eaa07097e69ee6d8546c1f6cf3f7d1449105734b3b1e4c18fd7b2) | up [0x1bab569b…](https://hsk.blockscout.com/tx/0x1bab569b6497e785a5cc09a620695caf46c987a70fee1b0294eb07edf9a2bdc2) | open | — |
| 10 | drift | WHSK/USDT | ≥3 bps | $0.08 | [0xfed862d8…](https://hsk.blockscout.com/tx/0xfed862d8dadce3c30564ab52c11914e8ef2481ea77852807838a7125e01a30e8) | up [0x6f2a7a5f…](https://hsk.blockscout.com/tx/0x6f2a7a5fc5aa8244cbfc903663d80ceafb9abfadf65e9cc7a46237fa87948a4f) | open | — |
| 11 | fade | WHSK/USDT | ≥2 bps | $0.05 | [0x0803f221…](https://hsk.blockscout.com/tx/0x0803f2213d538bbae8b8c5cbf041b58735b35be925af81746c24b04d901b463d) | — | open | — |

## Check it yourself

```bash
cd apps/desk && npx tsx scripts/verify-onchain.ts   # re-reads every event and checks each HSP payment on its own network
```

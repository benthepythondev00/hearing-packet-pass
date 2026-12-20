# Hearing Packet Pass

Live site: https://packet.heldandtold.com/

Browser-local co-parenting expense reconciliation and court exhibit packet assembler operated by HeldAndTold.

## Highlights
- **Zero-upload local architecture:** CSV/TSV exports (OurFamilyWizard, TalkingParents, AppClose, Venmo, Zelle, bank CSVs) and loose receipt/medical EOB folders are processed strictly inside the browser via the Web File API. Zero bytes of user files are sent to any server, keeping child medical EOBs out of cloud storage and FTC Health Breach Notification Rule scope.
- **Deterministic 3-pass matching:** Pairs ledger rows to receipt files by exact filename, normalized stem, and date/amount/vendor clues; flags missing receipts, possible duplicate entries, and unlinked orphan receipts in the folder.
- **Instant local outputs:** Download the full Bates-numbered reconciled CSV and a printable 5-exhibit court summary PDF with a local SHA-256 ledger fingerprint.
- **Demand validation for the $39 one-time pass:** Tracks real-file runs vs sample runs and $39 Hearing Packet Pass early-access reservation intent via GTM (`GTM-PQG7BMFT`), first-party `gclid`/`utm_*` attribution, and GDPR email capture.

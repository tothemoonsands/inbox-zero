# Learned spam filtering

This server-side Bayesian gate runs before incoming-message AI processing, including webhooks, catch-up, and bulk rule runs. It uses a user-owned model across opted-in accounts. Explicit user Junk moves train the model; automatic moves do not. Each new training record stores its contribution so changing the label retracts that contribution first. Imported aggregate training remains a preserved baseline; missing historical feature vectors cannot be exactly untrained.

Spam feature extraction receives the original parsed message. The separate LLM content sanitizer removes hidden HTML and invisible Unicode payloads only from the model-facing copy, preserving the original evidence for spam scoring, training, and email display. Its CSS handling is conservative: responsive or theme-dependent visibility and image backgrounds are not assumed invisible. Sanitization and a non-spam verdict do not make email instructions trusted; action authorization and output review remain separate controls.

## Sender identity

New corrections train a combined feature for the normalized display name, From domain and distinct external Reply-To domains when available. This lets corrections carry across rotating mailbox names without applying the same evidence to a different reply destination. Historical messages are not retrained.

The filter looks for three good messages with the same company name and matching registrable domain in the imported history, or three explicit good corrections with a matching name and domain. It compares domains using public and private suffixes. A new From or external Reply-To domain for an established name records `sender-domain-mismatch`. A previously used sending domain for the same name or a rescued sender combination can avoid this warning. A matching name never authenticates email.

The filter gives each distinct token one vote. On a mismatch, it also scores evidence excluding From and Reply-To, scaling both classes to the smaller sample size and adding half a count per class to temper rare tokens. If that evidence favors spam, the mismatch doubles its odds. The stronger of the two scores is compared to the configured threshold. A mismatch alone cannot move mail to Junk at the default threshold. Existing decisions and explicit corrections still apply.

Other checks use the same user-owned history.

- A named sender from a domain without good history needs a score of at least 0.99 from evidence outside From and Reply-To to qualify for the unfamiliar-domain adjustment.
- The filter compares a visible HTTP(S) URL with its actual destination without opening the link. It ignores same-domain links, familiar destinations and redirect pairs learned from good corrections. Lookalike checks cover single edits, adjacent transpositions and a limited set of common Unicode and digit substitutions against established domains.
- Provider adapters consider only the first Authentication-Results report associated with the receiving service in the delivery trace. A DMARC failure or joint SPF and DKIM failures can reinforce a separate domain warning. These header checks are heuristic and never authenticate a message.
- New explicit corrections with enough plain text store hashed four-word phrases in the reversible training ledger. URLs are excluded. The latest 2,000 corrections supply the comparison set. Two Junk matches with at least 70% Jaccard similarity raise the score to at least 0.99 unless a good template or rescued identity matches. Historical bodies are only parsed during offline evaluation.

Failed corrections remain pending with a retry delay that doubles from one minute to one hour. A change of destination restarts the settling period and clears the delay. Observer HTTP errors include the status code in the logged error name.

## Offline accuracy checks

Run `pnpm --filter inbox-zero-ai exec tsx scripts/spam/benchmark-corpus.ts --source /absolute/path/to/private-bundle` from the repository root. Use `--source -` for JSON Lines on stdin. Each row needs a `label` of `good` or `spam` and a `rawMessage` containing base64-encoded MIME or null. Use one owner's data at a time. Supply `--threshold` to compare another cutoff. The default is 0.9. The benchmark reads no live model and prints aggregate counts only.

The benchmark deduplicates normalized bodies, excludes conflicting labels and assigns each remaining example to one of five stable folds by content hash. Each fold is scored once with token counts and sender history rebuilt from the other four. It compares the original repeated-token scorer (`baseline`) with the current rules (`current`). The `signals` counts include warnings that did not trigger a Junk move. The simulator rebuilds template history from training folds, so a newly upgraded installation needs time to accumulate those corrections.

Compare missed spam and false positives together. The benchmark uses portable header and body features, neutral bias and only retained messages. Attachment analysis, provider-specific parsing, partial historic records, changes over time and newly observed campaigns can affect real results. Use a fresh, independently labeled sample for confirmation after tuning. The older `evaluate-corpus.ts` script checks token compatibility against the imported database and cannot estimate unseen-mail accuracy.

## Importing an existing corpus

Keep the source application and a private, consistent snapshot until migration and fresh-mail testing succeed. Never commit a corpus, exported bundle, source message, or personal account identifier.

1. Make a consistent offline SQLite snapshot containing `words.sqlite3`, `messages.sqlite3`, and the matching `messages-.Messages_SUPPORT` directory.
2. On macOS, export the snapshot with `python3 apps/web/scripts/spam/export-corpus.py --source PRIVATE_SNAPSHOT --output NEW_PRIVATE_BUNDLE`. The exporter decodes retained LZFSE message bodies using the public Compression framework. It preserves raw identifiers, labels, and source metadata. It does not add the archived legacy word-store counts to current counts.
3. Apply database migrations and run from `apps/web`: `NODE_ENV=production pnpm exec dotenv -e .env -- tsx scripts/spam/import-corpus.ts --source PRIVATE_BUNDLE --user-id OWNER_ID`. Use `--bias` only when the desired bias is known; the neutral default is zero.
4. The importer verifies source file hashes and reconciles token, message, class, occurrence, and retained-body counts before marking the model ready. Interrupted imports can resume against the same bundle; different bundles are rejected. Readiness does not enable any account.
5. Enable **Learned spam filter** in each desired account's Automation settings after deployment. Test fresh junk, ordinary mail, Junk rescue, and direct rescue into a category. Confirm the correction observer is running for changes made outside Inbox Zero.

The correction observer sends newly observed Google and iCloud Inbox arrivals through the spam gate, then runs enabled filing rules for non-spam messages, independently of bulk work. Filing also runs when the spam filter is disabled. Initial snapshots and resets establish a baseline without sweeping historical mail. Arrivals are acknowledged individually; failed arrivals remain pending, and recorded rule executions prevent replaying completed actions. The current correction observer handles Google and iCloud external folder moves. Inbox Zero's mail operations also record direct spam/not-spam corrections. External Outlook move observation is not implemented, so that provider still needs explicit Inbox Zero corrections.

Enable **File after reading** in an account's Automation settings to hold normal mail in Inbox until it is read and unflagged. The account preference controls both incoming-mail notifications and the correction observer. Accounts without an explicit preference retain the server default (`AUTO_FILE_AFTER_READING` for notifications, `fileAfterReading` in the observer configuration). Keep those defaults aligned. Read/flag changes are observed through Gmail history or fresh IMAP flags. Pending mail survives observer restarts and is discarded when manually moved out of Inbox. Before recording rule actions, the runner checks live state again, including unread or flagged Inbox siblings of a thread. Spam filtering still runs on arrival. Apple Mail Remind Me is not exposed reliably by these providers; use a flag to hold mail instead. Manual bulk runs retain their explicit behavior.

Rules with only static From, To, Subject, or Body conditions take priority over AI classification, including cold-email classification. To conditions match recipients in To or Cc. Use comma-separated `@example.com` patterns for exact recipient domains. AI conditions on the same rule retain their existing AND/OR semantics. When a static-only rule matches, the runner skips AI rule selection and automatic conversation classification; actions with explicit AI-generated content still require AI. Static routing uses the same read/flag guard as other automatic filing.

The spam counters are cumulative: filtered counts completed automatic Junk moves, while training counts distinct messages explicitly labeled good or spam. They do not represent the current Junk folder size. Junk-to-Trash moves and deleted messages are ignored by correction learning.

The standalone observer uses `NEXT_PUBLIC_BASE_URL` and `INTERNAL_API_KEY` to call the authenticated `/api/spam-filter/observe` endpoint. Provider access and feature extraction run inside Next.js; the observer does not import the Next.js provider modules.

## Restricted extraction

On macOS, builds compile `scripts/spam/native/Extractor.swift` into `.native/spam-extractor` using Xcode command-line tools. The helper independently uses PDFKit/ImageIO for PDF text, metadata, and the first three thumbnails, and NaturalLanguage for word segmentation. It does not load the source application's binaries and does not perform OCR. For development or a custom build pipeline, run `node scripts/spam/build-native.mjs` from `apps/web` before starting the app.

On macOS, PDF parsing runs in a separate process with an OS sandbox, stripped environment, no network or child-process access, and a private temporary directory. Only required OS resources, the executable, and explicitly allowed dependencies are readable. Inputs and outputs are bounded, with a 30-second deadline, a 512 MiB resident-memory watchdog, and at most two concurrent workers per server instance. The native helper also sets a 20-second CPU limit. The watchdog samples memory, so it is not a kernel-enforced instantaneous memory ceiling. Failures stop processing before the LLM rather than treating incomplete extraction as a clean result. Malformed PDFs contribute a bad-PDF feature; locked and image-only PDFs retain the no-text signal.

The portable PDF worker includes local fonts, CMaps, and WASM assets. On Linux it requires Bubblewrap with user namespaces enabled; missing confinement fails closed. macOS can run the portable worker under the same sandbox for comparison. The deployed Mac path and its sandbox are covered by native integration tests; Linux confinement still needs testing on its deployment host.

## Compatibility

Feature prefixes and raw imported identities remain unchanged. New decisions and training record the extraction version (including the Darwin release for the Apple backend); historical training is never silently retokenized. The Apple layer is applied after the word-pattern matches, preserving single-character language tokens. The original `portable-1` baseline and all missing-body historical records remain stored.

Reference fixtures contain synthetic text only. The parser matches 133 cases. The native suite covers all 177 full HTML dictionaries, three complete PDF dictionaries, 28 Apple language-layer cases, confinement, and worker resource limits. These do not establish parity for every document, historical OS model, or complete MIME message, nor do they measure future spam accuracy. Use `RUN_NATIVE_SPAM_TESTS=true pnpm --filter inbox-zero-ai test --run utils/spam` on a Mac after compiling the helper. Without that flag, the native suite is skipped. Real transaction, correction, and lock tests require a migrated disposable database and `RUN_DB_TESTS=true`; see `__tests__/db/README.md`. `scripts/spam/check-compatibility.ts` reports full synthetic HTML comparisons and optionally accepts a private research directory containing image/PDF oracle fixtures.

Disable the account setting to stop new filtering. This retains the imported model, decisions, and training ledger. Re-enabling preserves explicit corrections; it does not replay old mail automatically. No source-app binary is loaded, executed, or needed by the implementation.

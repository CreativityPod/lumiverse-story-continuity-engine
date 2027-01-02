# 1.13.0

- Choose Animation, Expression or Animation + Expression for each Living Cast speaker. Apply a saved portrait preset once and keep the expression visible between lines.
- Expression-only speakers keep their voices and highlighting without sending speech to ComfyUI. Existing assignments continue using Animation.

# 1.12.1

- **World and current scene**, main characters and the user character now collapse independently in the continuity snapshot. Main character voice menus stay visible when collapsed, just like NPC voice menus.

# 1.12.0

- Added Generate Scene for completed assistant replies in Bubble and Minimal with QuickGen 0.4.0. The prompt generator uses the selected historical checkpoint and existing Main Preset instructions.
- Added current Living Cast portrait shortcuts for compatible ComfyUI workflows and preserved saved portrait references on Regenerate.

# 1.11.6

- New branches inherit their parent’s Living Cast settings and portrait assignments on this device. Each chat can then be edited independently.

# 1.11.5

- Open **Manage Living Cast** from the gear beside the floating widget title, including during playback.
- Shortened the README to cover installation, the first chat, optional features and common tracking fixes.

# 1.11.4

- Keep reference prompt edits on Regenerate for portraits using QuickGen 0.3.1's ComfyUI Load Image controls, even without an Image Browser override.

# 1.11.3

- Restore the selected Image Browser reference and separate prompt edits when regenerating a Living Cast portrait with QuickGen 0.3.0. The reference stays in memory for the current portrait session.

# 1.11.2

- Connect Living Cast to ComfyUI on this device or a trusted LAN using **ComfyUI URL**. The default stays `http://127.0.0.1:8188`. SCE accepts private IPv4 addresses and loopback over HTTP or HTTPS.
- Restore each server’s portrait assignments and expressions when switching back to its URL. Existing local assignments carry over automatically.

# 1.11.1

- Start saved message players in Cast Voices chats at the Lumiverse TTS volume, with or without Living Cast. Manual volume changes and mute still work.
- Collapse **Display and Playback** together in **Manage Living Cast**. SCE remembers the choice per chat.
- Switch individual speakers to audio only while keeping their portrait, expression and voice. Portrait controls remain available.

# 1.11.0

- Generate portraits for tracked main characters and NPCs through the optional QuickGen 0.2.0 review dialog. Review the physical description and ComfyUI settings, regenerate or confirm a crop in Manage Living Cast.

# 1.10.5

- Use ComfyUI’s `/api` routes for Living Cast and document installation through ComfyUI Manager.
- Show **Preload queue size** and its compact numeric selector on one row.
- Disable **Animate portraits on this device** during Living Cast generation and playback. Stop live playback or pause saved replay to change the setting once rendering is idle.

# 1.10.4

- Place **Manage Living Cast** directly below **Living Cast** and above **TTS settings**. The button stays visible when collapsed and shows the portrait count even when animation is off.
- Set **Preload queue size** to 2–6 future speech passages per chat. The default is 4. SCE still makes one speech request at a time and prepares at most two animations at once.

# 1.10.3

- Reuse an existing ComfyUI portrait in **Manage Living Cast → Saved Portraits**. Choose a thumbnail and select **Use portrait** to assign the original file without cropping or uploading. Requires the updated ComfyUI-LivingCast project with `/livingcast/portraits`.

# 1.10.2

- Fix slow, low-pitched or accelerated saved speech when narration and dialogue use different audio sample rates. Cast Voices and Living Cast now save multi-part replies using the same samples used during live playback.
- Existing attachments stay unchanged. Use **Regenerate Audio** once on affected replies to replace them.

# 1.10.1

- Frame Living Cast portraits with a movable, resizable square and a live preview. **Upload** opens a local file and **Use portrait** saves a 512 × 512 PNG to ComfyUI.
- Select generated or non-generated images with Image Browser 0.1.10 or later. A disabled **Image Browser** button explains how to enable the picker. No new SCE permissions are required.

# 1.10.0

- Add optional Living Cast portraits for Cast Voices, including tracked NPCs and the narrator. Configure the local ComfyUI connection, portrait size and expressions per chat in this browser.
- Use ComfyUI-LivingCast render API v1 for new animations. Send speech directly without retaining a WAV, show render progress and request cancellation only for the current job. Save output paths so animations can replay after job links expire or ComfyUI restarts.
- Manage portrait assignments, expressions, gallery display and frame rate in **Manage Living Cast**. Choose Synchronized, Audio first or Cached only playback and control animation preloading and rendering progress.
- Let Living Cast prepare the character after a narrator passage early. With preloading enabled, SCE can submit the next job while ComfyUI renders the previous one.
- Preserve speaker identity when two people share a voice and synchronize silent FLOAT clips with live and saved message audio.
- Keep video on the ComfyUI machine. Use audio immediately on request or when rendering fails. Existing audio-only chats remain unchanged by default.

# 1.9.3

- Add **Save Library** and **Load Library** for reusable voice selections. Review exact ID matches, missing voices and unverified custom IDs before merging or replacing selections. Preserve assigned voices and role defaults.
- Choose a **TTS model** per character card or group chat. **Default model** follows the Lumiverse connection and preserves existing behavior. A named model stays selected when the connection default changes.
- Use the selected model for the Voice Library, previews and explicitly assigned voices. **Follow Lumiverse narrator** retains the narrator's own settings.
- **Use connection default** under **Default main character voice** follows the connection's voice and model, even with an empty Voice Library. NPCs inheriting that default follow both settings too.
- Keep saved voice settings when a model becomes unavailable. Use **Refresh models** to check again.
- Warn at 16 connection and model profiles per card or group chat and prevent new profiles from replacing saved ones.

# 1.9.2

- Save tracker settings automatically as they change.
- Add **Voice Library Match** for NPCs. Match tracked gender to enabled voices and prefer unused voices in the chat.

# 1.9.1

- Share Cast Voices TTS settings and the Voice Library across chats for the same character card. Group chats keep their own settings and library. Save voice preview text per user.
- Keep playback enablement, auto-play, and individual voice assignments per chat. Play saved assignments hidden from the library and label them with the voice name or ID.

# 1.9.0

- Add per-chat Cast Voices with narrator, main character, and NPC defaults, voice assignments in the Continuity snapshot, and a searchable voice library with previews. Play from Lumiverse’s speaker button and save audio to the selected swipe.
- In Local + Decision mode, evaluate all spoken quotes in one batch and use confident Decision matches first. Apply local attribution per quote when needed, including after the three-second deadline.
- Show Decision and local fallback counts, elapsed time, and fallback reasons during playback. Regenerate saved audio to use the updated attribution.

# 1.8.4

- Preserve the committed setup, export, and checkpoints across failed profile refreshes. Verify cleanup ownership during both scan and deletion.
- Use chat-selected character variants, group scenarios and speaker IDs. Flag skipped profile sections, ignore hidden drafts, collect consecutive player messages, and bound swipe context to the target's prior checkpoint.
- Advance relative countdowns from confirmed elapsed time and preserve accepted clocks during deadline-only retries. Private diagnostics show the reading and calculation evidence. Completed records release active timer and objective slots.

- Save named deadlines against the fictional clock. Calculate remaining time and expiry across scenes and calendar rollovers, and show public deadlines in the drawer.
- Track current countdown readings such as 47 hours left. Resolve an unset due time when the fictional clock is exact, and show the last reading while the due time is unresolved.
- Dim and disable Action buttons while their requests are pending. Restore each button when its request finishes or fails.

# 1.8.3

- Use schema 3 for saved state and setup imports. The engine still reads v1.8.2 chats and setup exports.
- Retire the `state_v1`, `state_v2`, and `public_v1` chat variables. Opening an existing chat removes live copies. Hosts with chat variable history cleanup also remove the copies in saved swipes. Use `state_v3` for full JSON or `public_v2` for observable JSON.

# 1.8.2

- Fix the extension load error on updated Lumiverse. Create, import, and export now use the host UUID helper for setup requests, with support for older hosts over HTTP.

# 1.8.1

- Group Tracker connection, Context retrieval and Retrieval Decision connection in a Connection settings disclosure directly below Show Widget. Start it collapsed and retain tracking warnings outside the disclosure.

# 1.8.0

- Add optional Jev-assisted context retrieval through Lumiverse's saved Decision connections, with a separate drawer selector and Decisions permission. Keep local selection as the default and automatic fallback.
- Evaluate the complete saved candidate state using batched typed Score questions for main-chat context and ordinary tracking. Supplement local selections, close character dependencies and retain existing prompt budgets, validation, branch checks and visual-only mirrors.
- Distinguish per-character knowledge, beliefs/suspicions and motivation in prompts. Retrieval does not establish presence, share private knowledge or enforce secrecy across external cards/lore/history.
- Bound Decision work with cancellation and local deadlines; cache identical successful retrievals briefly in memory. Reject invalid/oversized requests and malformed answers without retaining provider error prose. Show outcome/count metadata in the drawer.
- Discard pending chat injections after edits, swipes, revision/config/setup changes or deletion. Skip extra Decision work for setup, targeted repair and incomplete-field correction; preserve canonical schema 3 and existing saves/setups.
- Advance tracker contract to 11 without replaying valid checkpoints. Add regressions for indirect family references, relationship/objective dependencies, belief ownership, fallback, cancellation, cache isolation, settings and concurrent edits.

# 1.7.4

- Remove a deleted chat's tracking profile immediately instead of waiting for a pending tracker response. Retain a final queued cleanup for storage writes already in flight, and block later tracking and stale selection/status requests from restoring the profile.
- Clear the selected profile, private state, setup controls, prepared exports and floating widget on chat deletion through both the host event and backend notice. Preserve other chats' tracking files and extension settings.
- Add regressions for deletion during generation/storage writes, duplicate deletion events, late replies, restart and isolation from other chats. Older orphan files can still be removed with Clean Unused Tracking Files.

# 1.7.3

- Default tracker output to 16,384 tokens and allow up to 32,768 in both configuration validation and drawer controls. Default the tracker timeout to 300 seconds; preserve existing saved settings.
- Raise the reconciliation budget from 240 to 300 seconds to match the configured timeout and manifest allowance. Generation and its single repair continue to share the remaining deadline; completed catch-up checkpoints remain resumable.
- Retain and verify known AGE/GENDER in `story_continuity.visual_text_v1`; clarify that these two fields are included while other private profile data stays excluded. Existing chats can use Fill Missing Age / Gender for unknown values.

# 1.7.2

- Define relationship privateState as a concise current relationship summary, with separate guidance for publicStatus and boundaryOrConcern, asymmetric feelings, current commitments, uncertainty and user control. Consolidate selected existing recaps faithfully; keep scene context focused on current circumstances instead of accumulating past turns.
- State exact text limits in tracker instructions and report actual length/maximum, empty values and reserved markup in validation/repair. Preserve the 1,600-character limit and request meaningful summarization in the existing repair attempt. If still overlong, shorten plain privateState/immediateContext summaries at a sentence/word boundary with a persistent shortened warning; identity, boundary, clock, objective and physical safeguards remain intact.
- Resolve current warnings automatically after a later valid explicit replacement of the same entity/field. Deduplicate repeated failures, show readable entity names, and flag relevant pending fields in the next routine call. Keep historical checkpoints unchanged so branch rewinds and forks restore their own warnings; restarts retain successful resolution. Explicit retry skips warnings already resolved by later turns.
- Add bounded accepted-field receipts outside canonical state; infer actual value changes for older checkpoints without migration, new model calls or replay. Extend regressions for the reported 2,190-character failure, repair, shortening, clearing, same-value replacements, field/identity isolation, restart, forks/rewinds and drawer warnings. Tracker contract is now 10; canonical schema and macros stay unchanged.

# 1.7.1

- Save independently valid tracker changes when the single repair cannot fix every component. Invalid fields retain prior values; valid profile, clothing, clock and relationship changes survive unrelated failures. Usable original output can also survive a malformed or unavailable repair.
- Keep identity/reference dependents, proposed physical transitions and date/time rollovers together. Revalidate the retained full state, scope and selected branch before saving. Unrecoverable output and required initial-scene failures retain the existing pause/preview behavior.
- Add persistent Partial warnings and Retry Incomplete Tracking. Corrections can change only unresolved components of the original checkpoint; later turns replay from that correction when needed. Tracking can continue after partial saves, and warnings survive restarts and valid forks.
- Add partial diagnostics/totals and regression coverage for the reported privateState error, incomplete repairs, dependencies, retry isolation, new-record identities, baseline readiness, persistence and drawer controls. Tracker contract is now 9; canonical schema, macros and portable formats are unchanged, with no migration required.

# 1.7.0

- Add separate text profile.age/profile.gender fields for all characters. Extract established facts from cards/openings/lore; allow descriptive ages, ranges, ageless/apparent-age wording and Unknown. Never invent these fields as scene defaults or infer them from appearance/names/stereotypes.
- Include known AGE/GENDER in readable roleplay and visual text, with only these two profile fields whitelisted for ImageGen. Display them in the character drawer; preserve chronological/apparent-age distinctions and omit Unknown text.
- Upgrade saved schema-v1/v2 state and portable setups locally to schema 3. Add complete state_v3 and observable public_v2 macros while retaining state_v2/state_v1/public_v1 shapes. Existing visual_text_v1 gains AGE/GENDER labels; private fields remain excluded.
- Add Fill Missing Age / Gender for existing chats. Extract missing values from saved sources without rebuilding scenes or replaying turns; merge only still-unknown age/gender into saved snapshots and retain known facts, identity prose and provenance. Discard results on branch/source/navigation changes.
- Extend regressions for descriptive/unknown ages, numeric-response repair, migration, legacy macros, visual privacy, drawer controls, scoped filling, restart, portable setups and forks. Tracker contract is now 8; normal initialization adds no model call.

# 1.6.4

- Choose wholly missing initial date, time and weather together in the existing extraction call, fitting established setting and opening constraints. Preserve source facts, partial clocks, fictional calendars and brief weather without adding missing detail.
- Give missing weather concise contextual descriptions, optional plausible approximate temperature, and indoor/airless-world handling. Avoid unsupported climate/season/daylight assumptions, forecasts and future events. Automatic starting conditions apply independently of the optional scene-details checkbox.
- Use saved fictional date/time anchors when unconstrained and retain programmatic defaults as a safety backstop for Unknown/omitted output. No new model call, canonical field or setup migration; contextual fitting depends on the extraction model.
- Clarify ordinary time progression in the tracker and roleplay injection: conservative passage from completed dialogue/action, no fixed per-reply tick, no premature task completion or unsupported skip, and preserved clock uncertainty. Observation and real waiting do not advance time.
- Add coverage for contextual setup with optional details off, partial/non-weather-world values through repair, ordinary pacing, and persistence/mirrors/export/import of chosen conditions. Tracker contract is now 7; existing/imported baselines are not backfilled.

# 1.6.3

- Present the scene clock consistently in the drawer, turn injection and visual macro: month/day without Gregorian years, 12-hour AM/PM times and short time-of-day descriptions. Preserve source-established seasons and descriptions alongside exact clock values; keep standalone approximate values usable. Shared rendering preserves internal calendar precision and existing JSON formats, with no new model call or migration. Version remains 1.6.3.
- Fill unresolved initial date, time and weather in backend code, including Unknown, omitted and preserved-without-a-value responses. These fields no longer depend on the model following the scene-default policy or consume the single repair attempt.
- Save random fictional defaults before generation and reuse them for repair, explicit retry and worker restarts with the same sources. Extracted known, partial and fictional-calendar values take precedence. Successful canonical values travel through ordinary checkpoints, forks and portable setups.
- Keep routine updates, imported profile refresh, existing saved scenes, clothing rules and invalid-clock validation unchanged. No extra model call or canonical/portable schema change; tracker contract is now 6.
- Add regressions for always-Unknown model responses, omission/preserve, repair plus references/outfits, failed-setup retry, restart/reprocess/export/import, source-bound metadata validation and imported refresh.

# 1.6.2

- Keep initialization failure stages, stopped timing and diagnostic details in the drawer. Inline chat controls show a green profile-created bar when validated profiles exist, with a reminder to complete setup in Story Continuity; failures before extraction show a neutral paused message.
- Preserve the red widget attention marker, drawer diagnostics and explicit Retry Setup. Running progress/timing returns on retry; no transcript message, model call or saved-state change is added.
- Update the frontend lifecycle regression for profile/no-profile notices, drawer-only error details, widget attention and retry timing.

# 1.6.1

- Fix initialization validation order: report missing required starting date/time/weather and model-character outfits alongside reference/record errors before using the single repair. Previously, a repair could fix an undeclared user reference and only then discover the missing defaults, leaving no repair attempt available.
- Use field-specific targeted corrections that retain extracted profiles, appearance and other valid facts. Keep repaired records in their original cast/collection order and append only new declarations.
- Add an explicit initialization output checklist separating required starting defaults from optional grooming, mood and atmosphere. Routine tracking and imported profile refresh retain their no-invention rules.
- Preserve validated profiles as incomplete previews when starting defaults are missing; mark missing world defaults unavailable. Incomplete repair cannot commit or populate macros, and explicit Retry Setup remains required after failure.
- Reproduce the reported reference-plus-missing-defaults sequence, verify a single combined repair, user-state protection, preview/restart/retry behavior and phase-specific policy. Internal tracker contract is now 5; canonical schema, saved setups, labeled injection and the visual macro remain compatible.

# 1.6.0

- Render selected roleplay continuity as labeled scene, appearance/clothing, private character context, relationships, commitments and place sections. Keep canonical/tracker JSON and persistent identities unchanged; retain aliases and whole-value omission under a 24,000-character rendered-text budget.
- Prioritize scene context, physical continuity, knowledge, boundaries and commitments before long biographies. Omission continues to preserve established facts.
- Add `story_continuity.visual_text_v1`, an observable-only labeled mirror for ImageGen, and ready-to-paste parser instructions in `IMGGEN.md`. Preserve existing JSON macro formats; document the separate-parser freshness limitation.
- Standardize newly proposed exact fictional clock values, validate calendar/time ranges through the existing repair path, preserve approximate/fictional-calendar values and unchanged clock provenance, and strengthen elapsed-time, midnight/month/year rollover and deadline instructions. Existing/imported clocks are not backfilled.
- Add prompt budget, label/visual privacy, macro freshness, clock normalization, provenance and repair regressions. Increase the internal tracker contract to release old rejection pauses without replaying valid checkpoints.

# 1.5.4

- Fix the v1.5.3 compact-schema regression that constrained change-field names but lost enum constraints on their values. Scene/objective statuses and character roles/controllers now have field-specific value choices. Instructions and errors identify valid status values; casing and an unknown scene-status claim normalize conservatively.
- Field-specific repair preserves unaffected changes in the same record, including initial clock/weather while correcting scene status. Compact and legacy full responses share this behavior.
- A world/section failure during initialization no longer leaves an empty drawer when validated profiles are available. A persistent, explicitly incomplete preview shows validated profiles, places and available scene fields; failed world fields are marked unavailable.
- Preview data never becomes a checkpoint, injected story context, variable mirror or exported setup. Private profile facts remain opt-in, source changes invalidate previews, and successful setup retires them.
- Complete cached failed-response excerpts can restore an older setup preview without new model calls. Truncated evidence cannot recreate missing facts; Retry Setup remains explicit.
- Add regressions for the reported scene-status failure, field-only repair, enum constraints/normalization, private profile inspection, restart/reopen recovery, preview isolation, routine-failure visibility and successful retry cleanup.

# 1.5.3

- Tracker responses use compact field changes; unchanged facts inherit locally and new character declarations can omit unsupported profiles. Existing saves, setup exports, canonical schema and legacy full-response handling remain compatible.
- Preserved records restore their saved values before replacement fields are validated. Identity/controller checks remain enforced.
- Reference validation reports all offending aliases, indexed fields and missing declarations together. Targeted repair retains validated records and requires explicit replacements for rejected records; incomplete repairs cannot silently drop relationships.
- Repair preserves actual rejected text/tool arguments. Empty, malformed, wrong-type, reasoning-only, truncated, refused, missing-tool and transport responses receive distinct diagnostics; one shared deadline still covers generation and its single repair.
- Quiet requests clear narrative stop sequences, pin resolved connections, expose effective output mode, and support the selected OpenAI Responses preset format and an explicit Google mode.
- Bounded private response excerpts, attempt metadata and success/repair/failure totals persist outside canonical state. The drawer identifies pending and last tracked turns, explains saved rejection pauses, and clears private evidence on hide/navigation.
- Old contract rejection pauses can retry with the improved protocol without replaying successful checkpoints. Transient provider failures retain their automatic retry behavior; failed initialization retains explicit Retry Setup.
- Added recovery, dependency, atomicity, privacy, protocol-upgrade and provider-payload regressions plus an opt-in local Lumiverse provider smoke suite.

# 1.5.2

- Initial setup reports reading cards/lore, generating, validating, repairing when needed, saving, and readiness in the chat controls and drawer, with locally updated elapsed time.
- Failures retain their stage, stopped time and expandable error details; Create becomes **Retry Setup**. Status checks, navigation, events and settings changes no longer restart failed initialization.
- Interrupted runs and older failures remain inspectable across restarts. Retry uses the current choices/sources; an already valid baseline can finish saving without another profile generation.
- Progress stays outside story messages, canonical state and portable setups. Inline controls still retire after profile readiness, and successful imports recover locally without generation.

# 1.5.1

- New card setups automatically fill entirely missing outfits for model-controlled characters, alongside date, time and weather, in the existing initialization request.
- Preserve partial clothing descriptions and explicit absence of clothing; record inapplicability rather than forcing clothes onto characters that do not wear them. User-controlled outfits remain user-defined.
- **Fill missing scene details** now covers minor grooming, atmosphere and mild mood. Inline and drawer descriptions reflect the automatic outfit default.
- Unknown model-character starting outfits use the existing single repair limit. Saved outfits persist; routine tracking, existing saves and imports do not regenerate them. Canonical state and portable formats remain compatible.

# 1.5.0

- New card setups fill missing fictional date, time and weather during the existing extraction request, respecting established card/opening/lore constraints.
- Optional **Fill missing scene details** starts off and permits missing model-character outfit, minor grooming, mild mood and brief atmosphere. Inline and drawer choices stay synchronized and disappear after setup.
- Saved defaults survive reopen, turn reprocessing, forks and portable export/import. Existing/imported setups are not backfilled; routine tracking and imported-profile refresh cannot generate new scene defaults.
- Setup choice survives worker restarts; missing initial clock/weather uses the existing single repair limit with no new generation stage or canonical schema change.
- Reviewed tests remove redundant provider combinations, obsolete notice mocks and implementation-name checks while retaining behavior coverage and testing the new setup policy/lifecycle.

# 1.4.4

- Setup controls attach directly beneath the narrative opening; no hidden placeholder, progress, error or completion notice is posted. Legacy notices are removed even while awaiting setup.
- Import and Create use matching primary buttons, centered above shorter descriptions. Controls disappear on success while the opening stays intact.
- Chats without an opening retain drawer setup; progress, cancellation, retries, navigation and virtualized opening rendering remain supported.

# 1.4.3

- Startup buttons include short instructions explaining saved setup import and creation from the card/selected opening.
- Successful profile creation or import removes the entire temporary setup message, instructions and controls without posting a hidden completion notice.
- Older ready/interrupted notices are cleaned up without tracker calls or checkpoint changes. Import recovery anchors remain intact; deletion failures retry later and deleted notice IDs stay out of already assembled prompts.

# 1.4.2

- Routine tracker catalogs distinguish editable records from reference-only identities; provider schemas restrict entity records to selected IDs and new creation aliases while keeping character cross-references available.
- Place selection retrieves unique saved sublocations and places named in selected characters' positions, preserving ambiguity and numeric qualifiers.
- Unchanged records labeled `update` retain saved facts/provenance without consuming a repair. Changed out-of-scope records remain rejected, with all offending aliases/names supplied to the single repair.
- Rejected routine turns pause unchanged automatic retries across events and worker restarts. Explicit Reprocess, relevant edits/settings changes or refreshed sources/state allow retry; transient provider errors remain retryable. Existing checkpoints and setup files remain compatible.

# 1.4.1

- Chat widget matches Image Browser's 48 × 48 footprint and 32 × 32 icon size, with a colorful gradient book and gold bookmark.
- The artwork retains its colors while a compact badge indicates setup, processing, readiness or attention. Processing animation stays on the badge and respects reduced motion.
- Full-size click target, hover treatment and keyboard focus accompany the existing drawer shortcut, drag behavior and visibility preference.

# 1.4.0

- New startup message offers Import Saved Setup and Create From Character Card. The engine waits for the user's choice before extraction; canceling import preserves the choices.
- Shared inline/drawer handlers retain direct file-picker activation, prevent duplicate actions and ignore results after navigation. Completed setup retires the inline buttons.
- Import restores the saved setup without an unused initial tracker call. Existing initialized chats resume without another choice; pending choices survive reopens and worker restarts.
- Enabled floating widget appears before the first snapshot, reflects setup/generation/readiness, follows active-chat navigation and remains hidden on Home or specialized-card chats.
- Begin Story uses Lumiverse's supported triggerGeneration append option.
- Canonical schema and portable format remain compatible; optional startup fields extend the existing storage envelope.

# 1.3.0

- First-time initialization posts a single system notice before generating initial character profiles and story state, then updates that message to ready or failed.
- Retries and interrupted initialization reuse the notice. Ordinary updates and loading existing/imported state do not post new generation notices.
- Notices stay outside narrative tracking, source selection, branch fingerprints and roleplay prompts, and are hidden from recall embeddings where supported.
- Notice message events cannot trigger recursive tracker calls. Editing or deleting the notice preserves valid story checkpoints; notice I/O failures do not block tracking.
- Canonical saves, setup formats and Date Simulator routing remain compatible.

# 1.2.0

- Initialization, routine tracking, imported profile refresh and roleplay injection use short typed entity aliases instead of persistent IDs/GUIDs.
- Per-request provider schemas enumerate supplied aliases; plain JSON prompts receive the same identity and creation catalog.
- New characters, places, relationships and objectives use explicit creation placeholders and receive persistent IDs from the backend.
- Strict alias/reference validation prevents unknown IDs from silently creating replacement entities. Rejected output gets one repair; failure retains the last valid checkpoint.
- Canonical saves, imports/exports, chat-variable mirrors and fork identities remain compatible without migration. Date Simulator is unchanged.

# 1.1.0

- Routine tracker calls use extracted profiles and selected current state rather than resending full card sources.
- Local source lookup supplies bounded relevant excerpts for omitted stable facts. Original cards remain saved for initialization, profile refresh, lookup and portable export.
- Main roleplay injection selects the active cast, place and immediate context under a 24,000-character JSON budget. Omitted facts remain canonical and available for later retrieval.
- Scoped output merges preserve absent entities; out-of-scope updates are rejected before commit.
- Tracker schema v2 adds per-character relationship context and boundaries, with stable-field coverage informed by Date Simulator.
- Existing v1 state/setup data upgrades locally. Full v2 and legacy v1 chat-variable mirrors coexist.
- Existing drawer controls and Date Simulator routing remain available.

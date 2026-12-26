# Story Continuity Engine

Persistent character and world state for any character card. Version **1.11.4** is a separate Lumiverse Spindle extension with its own **Story Continuity** drawer, backend storage, and `story_continuity.*` chat variables.

## Install

1. Extract `release/Story_Continuity_Engine_v1.11.4.zip` into your Lumiverse `data/extensions` directory. The archive contains the top-level `lumiverse-story-continuity-engine/` folder with `spindle.json` and ready-to-run `dist` entries. Use Lumiverse's local extension discovery/reload workflow for that installation.
2. Grant **generation**, **interceptor**, **chat_mutation**, **characters**, and **chats**. These support quiet tracker calls, prompt injection, chat-variable mirrors, and card/chat reads. Grant **world_books** to include enabled constant entries from attached lorebooks and **ui_panels** for the floating widget. This extension does not modify character cards or lorebooks.
3. Open an ordinary character chat. Choose **Import Saved Setup** or **Create From Character Card** beneath the opening message, or use the matching controls in the **Story Continuity** drawer. A new chat is recommended for the first run.
4. Optionally select a tracker connection and structured-output mode. Changes save automatically. Without a connection selection, the host's default connection is used.

Built entries are included; installation does not require npm or the development dependencies. Core tracking uses the Lumiverse extension APIs. Optional Jev retrieval requires a host exposing the Decision API (`decisions-v1`); it is off by default and falls back to local selection when unavailable. A public repository has not been created or published.

## How it works

1. **Set up the chat.** Choose **Create From Character Card** to build a starting snapshot from the cards, selected opening, and enabled constant lore entries when permitted, or choose **Import Saved Setup** to reuse one. When creating from a card, the engine preserves established details and fills gaps in the starting date, time, weather, and outfits for model-controlled characters. **Fill missing scene details** also allows minor grooming, mood, and atmosphere. Unspecified profile facts such as age and gender stay `Unknown`.
2. **Track the story.** After each eligible assistant turn, a background model call updates character profiles and appearance, outfits and items, relationships, places, objectives, and the fictional clock. The tracker preserves established facts until the story changes them. You retain control of your character’s actions and internal state.
3. **Carry continuity forward.** The engine saves validated changes as a checkpoint and adds relevant saved details to the next roleplay prompt. If a tracker response is partly invalid, the engine can save valid changes and flag unresolved fields in the drawer.

Named deadlines are saved against the fictional clock. The engine shows current countdown readings even when the story date or time is unresolved. An exact current story clock and a current reading can establish the due time. Later readings update the countdown while the due time stays fixed. On a relative calendar such as Day 2, an exact elapsed hour also reduces a previously reported 47-hour countdown to 46 hours. A new end-of-turn reading starts a new relative calculation. Retry Incomplete Tracking preserves the accepted scene clock when repairing only a deadline. Private tracker diagnostics show the last reported reading, its source turn when available, and the clock or elapsed time used for the calculation. Public deadlines use the same month/day and AM/PM format as the current scene in the drawer. Active deadlines carry across scene changes in the roleplay prompt. Use **Reprocess Latest Turn** to pick up a missed reading in the latest eligible turn.

For image generation, use `{{getchatvar::story_continuity.visual_text_v1}}` to supply observable scene details. See the [ImageGen setup guide](IMGGEN.md) and [tracking architecture](ARCHITECTURE.md) for more detail.

Profile creation uses the selected card variants and group scenario. A source section that appears to have been skipped is flagged for review in the drawer. Refresh Card Profiles stages extraction and history replay before replacing a working setup. On an unchanged opening, revised date, time, or weather needs evidence from an edited source.

Turn updates include consecutive player messages and the recorded group speaker. Hidden drafts are excluded. Replacement swipes use the checkpoint before their target. The engine keeps completed objectives and closed deadlines in saved history, with a limit of 12 active records in each collection and the existing overall state-size limit.

### Optional Jev-assisted retrieval

Jev can bring additional saved characters, relationships, places, and objectives into roleplay prompts and tracker updates. It sends saved story state, including private details, and recent turn text to the configured Decision model. It only selects records. Core tracking uses local selection by default and falls back to it when Jev is unavailable.

To enable Jev, use a Lumiverse host with the Decision API (`decisions-v1`), configure a Decision connection, and grant the extension **decisions** permission. In **Tracker settings → Connection settings**, set **Context retrieval** to **Jev-assisted selection** and choose a Decision connection or keep the default. [Retrieval details](ARCHITECTURE.md#jev-assisted-context-retrieval)

## Drawer and widget

The drawer uses Lumiverse native switches, selects, numeric inputs, checkbox, and badge when available; older hosts get themed HTML controls. Advanced and private sections use persistent details elements so mounted controls survive collapsing.

Deleting a chat automatically removes its tracking profile, including saved state, checkpoints and diagnostics, and clears that chat from the drawer. Removal starts immediately even when tracking is still running; a final cleanup after pending work prevents an already-started storage write from restoring the file. **Clean Unused Tracking Files** can remove older leftovers, for chats the host confirms are gone under the recorded owner. Opening a live chat establishes ownership for older tracking files. Cleanup retains files whose owner cannot be verified.

- **Tracking enabled**, **Show Widget**, tracker connection, output mode, output budget, and timeout save automatically. Use **Refresh Connections** to reload the available connections.
- Startup **Import Saved Setup** / **Create From Character Card** choices beneath the opening message, with matching drawer actions and running setup stages/elapsed time. Failure details remain in the drawer; inline controls show the available profile or paused status and offer **Retry Setup**. While a file picker or setup request is pending, both actions are disabled to avoid duplicate choices.
- An observable snapshot of the world, characters/NPCs, public relationships, and recurring places.
- **Fill Missing Age / Gender** extracts only missing age/gender from saved card sources. It leaves known values, scenes, identity prose and other tracking intact. It does not reread newly edited card definitions; use Refresh Card Profiles for a deliberate full refresh.
- **Show Private Tracker State** explicitly reveals full state including profiles, secrets, knowledge, intentions, and objectives.
- **Reprocess Latest Turn** reruns the latest eligible turn against its preceding checkpoint.
- **Retry Incomplete Tracking** corrects unresolved components in the earliest partial checkpoint, preserving its accepted values before replaying later turns as needed.
- **Refresh Card Profiles** rebuilds a native baseline from the edited card and reconciles selected history. For an imported setup, it fills missing stable profile fields from that setup's saved sources while preserving its recorded scene and existing facts. Card edits are flagged before this action; opening edits/swipes rebuild native baselines automatically.
- **Clean Unused Tracking Files** scans only this extension's files, requires a second click to delete, and verifies candidates again. Malformed or unprovable files are retained.
- Action buttons dim and disable while their request is pending. They become available again when the request finishes, subject to the current chat's tracking and generation status.
- When **Show Widget** is enabled, the draggable, edge-snapping floating icon appears in an eligible chat as soon as its settings are available, including before a snapshot exists. It opens the drawer and reflects waiting for setup, generation, readiness or attention. It follows chat navigation, disappears on Home, respects reduced-motion preferences, and defers specialized cards to Date Simulator. Missing UI panels permission does not prevent tracking.
- The widget matches Image Browser's **48 × 48** footprint and **32 × 32** artwork. A purple/indigo/cyan book with a gold bookmark stays colorful in every state; its small indicator is amber for setup, cyan while processing, green when ready and rose with an exclamation mark for attention. Keyboard focus remains visible and reduced-motion settings disable the indicator pulse and hover transition.

“Private” means omitted from ordinary replies and the default snapshot. The model receives private state, the user can inspect it, and Lumiverse's prompt inspection can show the injected block. It is not encryption. The tracker is instructed to classify private facts correctly, but extraction accuracy still depends on the selected model.

## Cast Voices

Cast Voices reads assistant replies aloud using separate voices for narration, the main character, and NPCs.

1. Enable text-to-speech (TTS) in Lumiverse, set up a TTS connection, and grant SCE **Media** permission.
2. In the Story Continuity drawer, open **Cast Voices** and enable **Use Cast Voices in this chat**.
3. Under **TTS settings**, select a connection. Keep **Default model** to follow the connection’s current model, or select a specific model for this card. Switching connections resets this choice to **Default model**.
4. Open **Voice library** to preview and enable voices or add a custom voice ID. Then set the defaults for each role.

| Role | Voice and model |
| --- | --- |
| Narrator | **Follow Lumiverse narrator** uses the chat or global narrator’s voice and model. |
| Main character | **Use connection default** uses the connection’s voice and model, even with an empty library. Choose a library voice to use the card’s selected model. |
| NPCs | Leave **Default NPC voice** unset to inherit the main character’s voice and model. **Voice Library Match** selects voices by recorded gender and uses the main character default if no match is available. |

Individual assignments in **Continuity snapshot** override role defaults. Both individual assignments and **Voice Library Match** use the card’s selected model.

**Playback**

Select the speaker icon on a reply to generate or regenerate audio for that swipe. Use the message player to replay saved audio. Before enabling **Auto-play Cast Voices**, turn off Lumiverse’s **Auto-play responses** and interact with the chat once to allow browser audio.

With Cast Voices enabled, saved message players start at the Lumiverse TTS volume. This works with existing recordings and with Living Cast on or off. You can adjust the player volume or mute it without changing the recording.

When a reply has multiple passages, SCE saves them at the same sample rate so narration and dialogue keep their live pitch and timing. If an older recording sounds slow or unusually high or low, select the reply’s speaker icon and confirm **Regenerate Audio** once. This replaces the saved recording for that swipe. Download the old audio first if you want to keep it.

**Speaker detection**

SCE identifies speakers locally by default. For additional help, grant SCE **Decisions** permission and choose **Local + Decision** under **TTS settings → Speaker detection**. SCE sends the cleaned reply and tracked cast names to the Decision connection in one request. It falls back to local detection for uncertain matches, failed requests, or timeouts after three seconds. Unattributed dialogue uses the main character default.

**Saved settings**

Chats on the same card share TTS settings and the Voice Library. You can enable Cast Voices, turn on auto-play, and assign individual voices separately for each chat.

Each card or group chat stores up to 16 connection and model combinations. Switching back restores the library, role defaults, and that chat’s assignments. If a selected model becomes unavailable, playback pauses until it returns or you choose another model.

### Reuse a Voice Library

1. In **Cast Voices → Voice library**, select **Save Library** to export enabled voice IDs, voice details, provider, and model as JSON. The file excludes audio, credentials, character data, assignments, and role defaults.
2. In the destination library, select **Load Library** and choose the file. SCE checks exact, case-sensitive IDs against the live catalog. Use **Refresh voices** if the catalog is unavailable.
3. Review **Missing voices**. SCE skips duplicates and missing IDs by default. Unverified custom IDs are optional and may fail during playback. SCE warns you if the model differs and asks for confirmation if the provider differs.
4. Keep **Merge** to add voices or choose **Replace** to enable only imported voices. Select **Load Voices**. If no IDs qualify, the library stays unchanged.

Imports are limited to 4 MiB and 512 unique voice IDs. They affect only the current connection and model. Assignments and role defaults stay intact, but **Voice Library Match** may select different NPC voices.

## Living Cast

Living Cast is optional. It animates assigned speakers during Cast Voices playback using ComfyUI on this device or a trusted LAN. Your browser sends portraits and speech directly to the selected ComfyUI server. Speakers without a portrait stay audio only. SCE still saves the usual message audio to Lumiverse.

### Setup

1. Open Lumiverse over HTTPS or localhost in a modern browser. Enable Cast Voices, grant **Media** and **UI Panels**, then open **Story Continuity → Cast Voices → Living Cast**. Enable **Animate portraits on this device**.
2. Open **ComfyUI Manager**, search for **LivingCast** (package ID `comfyui-livingcast`), and install or update it. Restart ComfyUI. For a manual installation, use the [ComfyUI-LivingCast repository](https://github.com/CreativityPod/ComfyUI-LivingCast). No workflow file is required. If Lumiverse and ComfyUI have different origins, add the exact `--enable-cors-header` option shown in the drawer to your ComfyUI launch command and restart ComfyUI. Use only your trusted Lumiverse origin, including its port. Avoid wildcard CORS.
3. Set **ComfyUI URL**. Keep `http://127.0.0.1:8188` for this device. For another computer, see **LAN setup** below. Select **Check connection** and grant local network access if prompted. This checks `/api/livingcast/info` without sending speech or generating media.
4. Select **Manage Living Cast** below **Living Cast** and above **TTS settings**. The button stays visible when the section is collapsed. It becomes available when Cast Voices and **Animate portraits on this device** are on. Choose **Saved Portraits** to reuse an image, or crop a new one with **Generate**, **Upload** or **Image Browser**. Select **Use portrait** to confirm. **From speech** lets FLOAT infer that speaker’s expression. You can also choose a fixed expression per portrait.
5. Use the reply speaker icon to start or stop a performance. Use the saved message audio player for replay, pause, speed and seeking where available.

### LAN setup

Use the ComfyUI computer’s private IPv4 address, for example `https://10.0.1.25:8188`. The server must listen on that address. For example, if its LAN address is `10.0.1.25`, the [ComfyUI launch option](https://github.com/Comfy-Org/ComfyUI/blob/master/comfy/cli_args.py) `--listen 127.0.0.1,10.0.1.25` enables both local and LAN access. Restrict access to trusted devices using your firewall. Keep ComfyUI off the public internet. CORS alone does not restrict network access.

SCE accepts HTTP and HTTPS for `localhost`, `127.0.0.1`, `[::1]` and the [private IPv4 ranges](https://www.rfc-editor.org/rfc/rfc1918.html) `10.0.0.0/8`, `172.16.0.0/12` and `192.168.0.0/16`. Enter the address and optional port without credentials or a path. Public IPs and other hostnames are rejected. For LAN use, prefer HTTPS with a certificate your browser trusts. HTTP sends speech and images unencrypted and some browsers [block HTTP requests from HTTPS pages](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Mixed_content).

SCE remembers portrait assignments and expressions separately for each server address in this chat. The protocol, host and port identify a server. Switching back restores that server’s assignments. Files stay on the original server. Use the original URL for saved animation replay.

### Manage Living Cast

Collapse **Display and Playback** to bring portraits to the top. Use the switch beside a character or the narrator to hide their portrait and skip animation during generation and replay. Their voice stays audible. You can still manage the image and expression while the switch is off. Switch it back on to use the assigned portrait again. SCE remembers these choices per chat in this browser.

The speaker switches and **Animate portraits on this device** are temporarily disabled while Living Cast generates or plays a reply. Stop live playback or pause saved replay to change them. If a render is still running in **Audio first** mode, wait for it to finish or choose **Skip render**. **Manage Living Cast** stays available.

**Saved Portraits** shows portraits saved by SCE in the connected ComfyUI server’s `input/LivingCast/portraits/` folder, newest first. Select a thumbnail and choose **Use portrait** to reuse the file in any chat without cropping or uploading it again. **Remove** clears only the speaker’s assignment. The portrait remains available here. This gallery requires ComfyUI-LivingCast with the `/api/livingcast/portraits` route and works independently of Image Browser. Thumbnails load through ComfyUI’s `/api/view` route.

**Generate** opens a separate QuickGen review above Manage Living Cast for a main character or NPC. Enable QuickGen 0.2.0 or later and grant it **Image Generation**. Save a ComfyUI image workflow with a positive prompt mapping in Lumiverse ImgGen. No change to your Active Main Preset is needed.

For a **reference portrait**, use QuickGen 0.3.0 or later and a workflow with a mapped initial image (`init_image`). Grant **Images** to both QuickGen and Image Browser. In QuickGen, select **Image Browser** below **Negative prompt**, choose one image and confirm **Use image**. The positive prompt switches to an editable instruction to preserve the person's appearance. You can generate even if the character has no tracked physical description. **Clear** removes the override and restores the character prompt if no Load Image input remains selected. **Regenerate** reopens the same reference and edits until you finish or cancel this portrait.

With QuickGen 0.3.1 or later, select a ComfyUI file in **Workflow fields** using a **Load Image** dropdown or its gallery button. The portrait prompt switches to the reference draft when a file is selected, including a workflow default. QuickGen remembers the filename with the workflow. Check it before generating for another character.

Review the visible physical details from the selected character and edit the prompt, composition, negative prompt, workflow and custom fields. Enter a description if SCE has no appearance details. **Generate image** saves the original in Lumiverse and opens the same crop editor as Upload. **Regenerate** reopens the review with your edits. Cancelling that review keeps the previous crop. Only **Use portrait** uploads the crop to Living Cast and changes the assignment. Cancelling does not delete generated originals from Lumiverse.

**Upload** opens your device’s file picker. **Image Browser** opens your Lumiverse library on **All**. Filter by **Generated** or **Non-generated**, select one image and click **Use image**. The button stays visible when unavailable. To enable it, install or update [Image Browser](https://github.com/CreativityPod/lumiverse-image-browser) to version 0.1.10 or later, enable the extension and grant it **Images**. Local uploads work independently.

The crop editor accepts PNG, JPEG and WebP images up to 16 MB. Drag the square to move it, drag a corner to resize it, or tap the image to center the square there. Use **Crop size** for finer control. With the square focused, use the arrow keys to move it and + or − to resize. Hold Shift for larger steps. **Reset** restores the largest centered square.

Check the live preview and leave enough room around the face. Selections below 512 pixels may look soft. **Use portrait** sends only the finished 512 × 512 PNG to the selected ComfyUI server. Transparent areas get a dark background. The original stays unchanged. **Cancel** keeps the existing portrait and expression. Replacing a portrait preserves the expression.

**Display** controls portrait size, names, speaker highlighting and automatic scrolling. You can show only the active speaker or hide the gallery when idle. Portrait size affects the gallery only.

**Playback** defaults to 25 FPS and **Synchronized**. Choose a frame rate and mode for new performances.

- **Synchronized** waits for each animation before starting its line.
- **Audio first** starts speech as soon as it’s ready. A late clip joins at the current audio position or becomes available for later replay.
- **Cached only** uses matching clips at the selected frame rate and shows stills for missing clips. It never starts a new animation render.

With **Preload next animation** on, **Preload queue size** controls how many future speech passages SCE prepares during generation. Choose 2–6 passages per chat. The default is 4. A larger queue can reduce pauses between speakers, but uses more memory and can generate speech you never hear if you stop early. SCE requests one passage at a time and prepares at most two animations at once.

Turning preloading off disables the dropdown and keeps its saved value. SCE still buffers the next speech passage and starts preparing its animation when that passage begins. Queue changes apply to the next generation. Saved replay continues to buffer just the next matching clip when preloading is on.

**Show rendering progress** displays the active and queued jobs. Hover over a shortened message to see the full text. Both options default to on. Settings save automatically for this chat in this browser.

### Storage and limits

- ComfyUI keeps portraits under `input/LivingCast/portraits/` and silent MP4s under `output/LivingCast/dialogue/`. SCE sends speech to the selected server’s render API with `embed_audio` and `keep_uploaded_audio` off. Removing a portrait unassigns it. It leaves files on disk. Manage those directories manually when the files are no longer needed. ComfyUI may retain additional temporary files and history.
- Per-chat settings, file references and saved audio timelines live in this browser profile under this Lumiverse origin. Clearing site data or switching devices loses those references. No video bytes are stored in browser databases. Use the same browser profile and ComfyUI library to replay animations.
- For next-day replay, update LivingCast in ComfyUI Manager, restart ComfyUI and select **Check connection** to verify saved replay support. Keep ComfyUI running at the same address when you play saved audio. New animations can replay after a restart or history cleanup as long as their MP4s remain in place. Missing clips, changed portraits or expressions, and expired links from older versions fall back to stills with saved audio.
- Passages over 30 seconds use stills. If rendering fails or takes over 90 seconds, playback continues with audio. **Audio now** or **Skip render** skips further animation work for this reply. Other ComfyUI jobs are left alone.
- Speaker detection follows Cast Voices. A single main character can represent unattributed dialogue. Ambiguous group dialogue and untracked NPCs have no assigned portrait. Native playback that bypasses the saved HTML audio element cannot drive the gallery.


## Original setup import/export

**Export Initial Setup** saves the original first eligible opening checkpoint, even after later play or reprocessing. It includes card sources and complete private initial state, with portable provenance. It does not include later checkpoints, chat IDs, or transcript history.

The secure-browser Save As API is used when available. Otherwise, **Download JSON File** appears. Canceling Save As writes nothing. Switching chats invalidates a pending export.

**Import Saved Setup** in the startup controls and **Import Setup — Choose File** in the drawer use the same picker and accept this extension's JSON format in a fresh generic chat with no user turns or generation in progress. No unused extraction call is needed before importing. An already-created greeting baseline does not prevent a later import while the chat is still fresh. Import validates the file before appending one neutral confirmation with private metadata. The metadata anchor can restore state after sidecar loss or a fork. **Begin Story** generates an observable opening through the host's normal generation API without a tracker call or fictional-clock advance. Editing, swiping away, or deleting the import anchor deactivates its state. Use a matching card for a reusable setup so its voice remains consistent.

## Compatibility and limits

- Date Simulator v1.4/v1.5 and Storyteller v1.6 cards/anchors are deferred to **Date Simulator Continuity Engine**, preventing overlapping generic injection. Their existing extension is unchanged. Its setup files are not accepted here.
- Initialization reads enabled **constant** lore entries attached to the cards when permitted. Conditional lore remains governed by Lumiverse activation; this release learns resulting facts from completed narrative rather than copying every conditional entry into state.
- State supports up to 24 characters total, 48 relationships, 32 places, and 12 objectives. Text fields allow 1,600 characters; total canonical state is capped at 64,000 characters. Original card/lore sources are capped at 96,000 characters. These are ceilings, not target lengths.
- Original-source retrieval uses local keywords and topic matching, capped at eight excerpts and 6,000 serialized characters per update. Long passages are marked partial. Matching is conservative and may miss a relevant detail; it does not make an extra LLM call to search. Use **Refresh Card Profiles** for deliberate re-extraction when needed.
- Schema 3 is the minimum supported story state. The engine resumes v1.8.2 checkpoints and imports its initial setup files directly. Stable participant data includes identity, disposition, preferences, relationship context, and boundaries. The starting scene is saved in the world and character baseline. **Fill Missing Age / Gender** can backfill unknown values from saved sources.
- `story_continuity.state_v3` contains the full state. Use `story_continuity.public_v2` for observable JSON with age and gender, or `story_continuity.visual_text_v1` for ImageGen text. Update presets that read the retired `state_v1`, `state_v2`, or `public_v1` keys. The engine removes those variables when it checks a chat, including an imported chat when it is opened. Lumiverse hosts with chat variable history cleanup also remove the keys from saved swipe snapshots.
- Tracker output supports 400–32,768 tokens (default 16,384). Timeout supports 5–300 seconds (default 300). Original output and its one repair share a deadline, capped by the remaining 300-second reconciliation budget. Large existing chats can require another reprocess pass after that budget; completed checkpoints are retained.
- **Auto**, **OpenAI-compatible JSON Schema**, **OpenAI Responses JSON Schema**, **Anthropic Tool**, **Google JSON Schema**, and **Plain JSON (prompt only)** are selectable. Auto selects a structured mode for recognized providers; other providers use prompt-only JSON. Quiet tracker requests clear narrative stop sequences and pin a resolved default connection. OpenAI mode uses Responses formatting when the selected preset requests it and is readable, otherwise Chat Completions formatting. Explicit Responses mode works without the additional host Presets permission. The drawer records the effective mode. Schemas enumerate entity aliases and permitted field paths; strict local validation owns cross-record dependencies, field bounds, role protection and provenance.
- The engine records continuity. It does not autonomously simulate off-screen actions, forecast real weather, invent missing history, or replace the host's character definition.

## Development and validation

```sh
npm ci
npm run check
npm run package
```

`npm run check` builds both entries, runs schema/alias/state/context/tracker/backend/DOM tests, and validates the package. Tests cover message-free setup choices, initialization stages/timing and explicit retries, legacy notice cleanup/filtering, GUID-free context, identity allocation and repair, cross-references, provider formats, routine context selection/budgets, retired variable cleanup, v3 saves, privacy/user control, branch edits and stale results, forks, import recovery, frozen exports, navigation, cleanup confirmation, and native/fallback drawer controls. Package validation starts the built backend and verifies the frontend's `setup` export.

`npm run smoke` explains the opt-in live provider suite without making requests. To run it, set `LUMIVERSE_URL` to your local server, `STORY_SMOKE_CONNECTION` to an existing connection ID, and `LUMIVERSE_COOKIE` if your server requires session authentication; then use `npm run smoke -- --live`. Optional `STORY_SMOKE_OUTPUT_MODE` overrides Auto. The suite exercises initial extraction, clothing changes and a new NPC through Lumiverse's real quiet-generation endpoint, using synthetic fixtures and up to six generations. It creates no chats or saved story state and prints only outcome/usage/timing metadata. Live results are separate from deterministic unit-test coverage.

For a standalone visual preview, serve this directory locally and open `test/browser-preview.html`. It uses the actual frontend with fixture data and simulated setup transitions, including an import-picker cancellation. It does not access Lumiverse or make model calls. Startup controls, the pre-generation widget and the drawer have been inspected in dark and light themes. Live provider behavior and an installed Lumiverse session still require an integration run.

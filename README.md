# Story Continuity Engine

Story Continuity Engine (SCE) helps Lumiverse remember what changes during a roleplay. If a character lends you a coat, SCE can track who has it, where you are and how much story time has passed. It brings relevant details into the next reply.

[Install](#install) · [First chat](#start-your-first-chat) · [Drawer guide](#story-continuity-drawer) · [Cast Voices](#cast-voices) · [Living Cast](#living-cast) · [ImageGen](#imagegen)

## Install

1. In Lumiverse **1.1.6 or later**, open **Extensions → Add Extension**. Under **Install from Source**, paste the repository URL and install it.

   ```text
   https://github.com/CreativityPod/lumiverse-story-continuity-engine
   ```

2. Enable **Story Continuity Engine**. Grant `generation`, `interceptor`, `chat_mutation`, `characters` and `chats` for tracking. Add `world_books` to include constant lorebook entries and `ui_panels` for floating widgets.

If you have the release ZIP, extract it into Lumiverse’s `data/extensions/` folder and choose **Add Extension → Import Local**. If you don’t see **Add Extension**, ask your server administrator to install SCE.

## Start your first chat

1. Open a new character chat. Under the opening message, choose **Create From Character Card**.
2. Open the **Story Continuity** drawer directly or through the floating book icon. When you see **Story continuity is current**, check **Continuity snapshot** for the starting scene and cast.
3. Chat as usual. SCE updates the story after each assistant reply using your default model connection. To choose another, open **Tracker settings → Connection settings → Tracker connection**.

Tracking makes additional model requests that may count toward your usage. The model can receive private story details that are hidden from the snapshot.

## Story Continuity drawer

The status at the top shows whether SCE is ready, updating or needs attention. **Revision** and **Last revised** show the saved version and when it changed. Open the sections below to look up a control by its name.

<details>
<summary><strong>Saved setup</strong> — Start from a card or reuse a starting scene</summary>

| Control | What it does |
| --- | --- |
| **Create From Character Card** | Builds the cast and opening scene from the card, greeting and available lore. SCE fills gaps in the date, time, weather and character outfits. |
| **Fill missing scene details** | Also lets the model add minor grooming details, mood and atmosphere. |
| **Export Initial Setup** | Saves the original scene and private profiles as JSON. Later turns stay in the chat. Use **Download JSON File** if the browser offers it. |
| **Import Setup — Choose File** | Loads that JSON in a fresh chat before your first message. The same action is called **Import Saved Setup** under the greeting. |
| **Begin Story** | Generates an opening from the imported setup. |
| **Show error details** · **Retry Setup** | Check why setup stopped, correct the problem and try again. |

</details>

<details>
<summary><strong>Tracker settings</strong> — Control updates, model choice and context</summary>

| Control | What it does |
| --- | --- |
| **Tracking enabled** | Turns automatic story tracking on or off. |
| **Show Widget** | Shows the floating book shortcut. Amber means setup, blue means updating, green means ready and red means attention. Requires **UI Panels**. |
| **Connection settings → Tracker connection** | Chooses the model connection that reads each turn and updates the story. Leave it on **Active default connection** to follow Lumiverse. |
| **Context retrieval** | **Local selection** finds relevant saved details on its own. **Jev-assisted selection** asks a Decision model to pick additional details for chat and tracking. |
| **Retrieval Decision connection** | Chooses the model for Jev. It receives recent text and saved story details, including private information. Requires **Decisions** permission. |
| **Advanced settings → Structured output mode** | Start with **Auto**. You can select a JSON Schema format for OpenAI or Google, **Anthropic Tool**, or **Plain JSON (prompt only)** for other models. |
| **Maximum tracker output tokens** | Caps each update at 16,384 tokens by default. Raise it if updates get cut short. |
| **Tracker timeout in seconds** | Sets how long SCE waits for an update (5–300 seconds). |

</details>

**Cast Voices** adds [spoken dialogue](#cast-voices) and [animated portraits](#living-cast). Both are optional.

**Continuity snapshot** shows the current scene, deadlines, cast, public relationships and places. Select **World and current scene**, a character name or a place name to expand its details. Each section starts collapsed and keeps its open or closed state as the snapshot updates. The main character and NPC voice menus stay visible below their headings when collapsed. The user character has no voice menu.

Expand a play-time NPC or place and select **Delete** to remove it from the latest snapshot. Deleting an NPC also removes their tracked relationships and objectives from that snapshot. SCE protects the original setup and names it finds in saved card or lore sources. Earlier snapshots and chat messages are preserved. Reprocessing turns or encountering the entity again can bring it back.

### Actions

| When you want to… | Choose |
| --- | --- |
| See a newly added tracker or Decision connection | **Refresh Connections** |
| Recheck a detail missed in the latest reply | **Reprocess Latest Turn** |
| Repair a partial update while keeping accepted details | **Retry Incomplete Tracking**. SCE may replay later turns. |
| Rebuild profiles after editing a character card | **Refresh Card Profiles** |
| Fill only unknown ages or genders from saved card details | **Fill Missing Age / Gender** |
| Find leftover tracking files for deleted chats | **Clean Unused Tracking Files**. Review the count, then confirm deletion. |

**Private tracker state** can reveal spoilers. Turn on **Show Private Tracker State** to inspect secrets, intentions and objectives. Open **Tracker diagnostics and response excerpt** to investigate a failed update.

## Cast Voices

Set up text-to-speech (TTS) in Lumiverse and grant SCE **Media** permission. Turn on **Use Cast Voices in this chat**, choose a **TTS connection** under **TTS settings**, then open **Voice library** to enable voices.

Click the speaker on a reply to generate or stop speech. Use the message player to replay it. **Regenerate Audio** replaces the recording for the selected reply.

**Auto-play Cast Voices** reads new replies automatically. Turn off Lumiverse’s **Auto-play responses** first to avoid hearing replies twice.

<details>
<summary><strong>TTS settings</strong> — Choose voice defaults and identify speakers</summary>

| Control | What it does |
| --- | --- |
| **TTS model** · **Refresh models** | Follow the connection’s **Default model** or select a specific one. Refresh reloads available models. |
| **Default narrator voice** | Follows the Lumiverse narrator unless you choose a library voice. |
| **Default main character voice** | **Use connection default** follows the connection’s voice and model. A library voice uses your selected TTS model. |
| **Default NPC voice** | Inherit the main voice, pick one voice or use **Voice Library Match** to match enabled voices by tracked gender. |
| **Speaker detection** | **Local** identifies speakers from the reply. **Local + Decision** also sends the reply and cast names to the **Speaker Decision connection**. Requires **Decisions** permission for model assistance. |
| **Show playback summary in chat** | Shows how many quotes the Decision model matched and how many used local detection. |

</details>

<details>
<summary><strong>Voice library</strong> — Preview, enable and transfer voices</summary>

| Control | What it does |
| --- | --- |
| **Search voices** · **Enabled only** · **Refresh voices** | Find voices, filter to your selections or reload the provider’s catalog. |
| **Preview text** · **Reset to default** | Enter a sample line or restore the original. Click a voice’s speaker icon to hear it. Check the box to make it available for assignments. |
| **Add by voice ID** | Enter a provider’s custom ID and select **Add voice**. |
| **Save Library** | Exports enabled voice IDs and details as JSON. Recordings and character assignments stay separate. |
| **Load Library** | Review missing voices and unverified IDs. **Merge** adds to your selections. **Replace** keeps only imported selections. Confirm with **Load Voices**. |

Chats using the same card share TTS settings and the voice library. Individual voice assignments and auto-play are specific to each chat.

</details>

## Living Cast

Living Cast shows a portrait for each speaker during Cast Voices playback. Use a trusted ComfyUI server. It stores portraits, expressive images and silent clips. Only animated speakers send speech to ComfyUI.

1. Enable Cast Voices and grant **UI Panels**. Install [ComfyUI-LivingCast](https://github.com/CreativityPod/ComfyUI-LivingCast) through ComfyUI Manager and restart ComfyUI.
2. Open Lumiverse over HTTPS or localhost. Under **Cast Voices → Living Cast**, turn on **Enable Living Cast on this device**. Set **ComfyUI URL** to your local or trusted LAN server and select **Check connection**. If needed, add the CORS option shown in the drawer to your ComfyUI launch command and restart it.
3. Open **Manage Living Cast**, choose **Upload** or **Saved Portraits** beside a speaker, then select **Use portrait**. Choose a **Portrait mode** for each speaker. Click the speaker on a reply to play it.

| Portrait mode | During speech | Between lines |
| --- | --- | --- |
| **Animation** (default) | Lip-sync video | Original portrait |
| **Expression** | Highlighted still, no video job | Selected expression |
| **Animation + Expression** | Lip-sync video | Selected expression, also visible before the first line |

For expressions, install the [LivingCast expression API dependencies](https://github.com/CreativityPod/ComfyUI-LivingCast#livingcast-expression-api) including AdvancedLivePortrait-Universal. Select a preset and click **Apply expression**. Keep the dialog open until the thumbnail updates. Each image comes from the saved original. If you replace the original, apply a new expression. Leave **Show active speaker only** and **Hide gallery when idle** off to see expressions after speech.

Replay uses the current portrait mode and expression. It plays compatible clips from the recording without generating new media. Lines recorded in Expression mode have no clip. If an expression file is missing, the original appears until you apply the preset again.

The **gear beside Living Cast** on the floating widget reopens the same dialog. Changes save automatically. If the widget is hidden, use the drawer.

When you branch a chat, the new chat copies its parent’s Living Cast settings and portrait assignments from this browser. Later changes stay in the chat where you make them.

<details>
<summary><strong>Manage Living Cast → Display and Playback</strong> — Adjust the gallery and animation timing</summary>

| Control | What it does |
| --- | --- |
| **Portrait size** · **Show character names** | Resize the portraits in the widget and toggle captions. |
| **Highlight active speaker** · **Automatically scroll to speaker** | Outline the speaker and bring their portrait into view. |
| **Show active speaker only** · **Hide gallery when idle** | Limit the gallery to the speaker or hide the widget between performances. |
| **Frame rate** | Choose 10, 12, 15, 20 or 25 frames per second for new clips. |
| **Playback mode** | **Synchronized** waits for each animation. **Audio first** starts speech immediately and adds animation when ready. **Cached only** reuses existing clips and shows stills for missing ones. |
| **Preload next animation** · **Preload queue size** | Prepare 2–6 speech passages ahead (default 4) to reduce pauses. Larger queues use more memory. |
| **Show rendering progress** | Show active and queued work on the widget. During rendering, **Audio now** or **Skip render** continues this reply with audio. |

</details>

<details>
<summary><strong>Manage Living Cast → Portraits</strong> — Assign, crop or remove a portrait</summary>

| Control | What it does |
| --- | --- |
| **Speaker switch** | Turn it off to keep the voice and hide the portrait. Pause or stop playback and let rendering finish before changing it. |
| **Animation emotion** | **From speech** lets FLOAT infer the emotion for the clip. A fixed emotion overrides it. |
| **Expression** · **Idle expression** | Choose a still from the server’s default presets. **Apply expression** generates or reuses the image independently of animation emotion. |
| **Upload** · **Image Browser** | Pick a local PNG, JPEG or WebP, or crop a Lumiverse image with [Image Browser](https://github.com/CreativityPod/lumiverse-image-browser) 0.1.10 or later. Grant Image Browser **Images** permission. |
| **Saved Portraits** | Reuse an existing portrait from this ComfyUI server without cropping it again. |
| **Generate** | Opens [QuickGen](https://github.com/CreativityPod/lumiverse-quick-gen) for a main character or NPC. |
| **Crop size** · **Reset** | Drag the square to frame one face. Resize with a corner or slider. Reset restores the largest centered square. |
| **×** · **Cancel** | Discard the crop and return to Manage Living Cast. Clicking outside the editor keeps the crop open. |
| **Regenerate** · **Use portrait** | Regenerate reopens QuickGen with your edits. Use portrait confirms the selection. **Cancel** keeps the previous assignment. |
| **Remove** | Unassigns the portrait. The saved file remains on ComfyUI. |

</details>

<details>
<summary><strong>QuickGen · Portrait</strong> — Generate from a description or reference image</summary>

Use QuickGen 0.3.1 or later for the options below. Grant it **Image Generation** and save a ComfyUI workflow with a mapped positive prompt in Lumiverse ImgGen.

| Control | What it does |
| --- | --- |
| **ComfyUI connection** · **Workflow** | Choose the server and saved workflow for this portrait. |
| **Positive prompt** | Starts with the tracked appearance. With a reference, it switches to instructions for preserving identity. **Reset from SCE** or **Reset to default** restores the active prompt. |
| **Composition** · **Negative prompt** | Set framing and lighting before the positive prompt. Describe what to avoid if the workflow supports it. |
| **Reference image** | Map the initial image (`init_image`) to choose a reference through **Image Browser**. Grant **Images** to both extensions. **Clear** removes the override. |
| **Workflow fields** | Adjust exposed settings. The picture icon beside **Load Image** opens a searchable gallery. **Refresh ComfyUI images** reloads the filenames. Both require QuickGen’s **CORS Proxy** permission. |
| **Run options** · **Generate image** | Choose the output node and timeout. **Generate image** saves the original in Lumiverse and opens the crop editor. |

**Check the Load Image filename when switching characters.** A saved workflow image also activates the reference prompt, even after you clear an Image Browser selection.

</details>

## ImageGen

### Generate a scene from a reply

Enable QuickGen 0.4.0 or later. Select **Generate Scene with QuickGen** at the left of the Bubble toolbar or in the Minimal footer. Expand **Selected reply** in the updated QuickGen dialog to read the full message. The heading shows the swipe position when there are alternatives. The **Context messages** hint accounts for the history available at that reply. This works with Cast Voices and Living Cast turned off.

1. Choose a ComfyUI workflow, Main Preset and characters. For a reference workflow, select an assigned portrait, Saved Portraits or Image Browser where supported.
2. Choose **Generate Prompt** for a chat-aware preset. SCE uses the tracking LLM connection and up to ten messages ending at that reply. **Apply Prompt** resolves a plain Custom preset directly. **Manual prompt** skips both steps.
3. Review the text and choose **Generate Image**. The result stays in the image library. **Insert into chat** adds a new message at the end, leaving earlier replies intact.

If tracking is unavailable, **Use this message only** explicitly limits the draft to that reply. The assigned portrait reflects the current Living Cast choice for this chat and server. See the [Scene guide](IMGGEN.md#quickgen-scene) for details.

Add `{{getchatvar::story_continuity.visual_text_v1}}` to a **Chat-aware Custom** ImageGen preset to describe the visible scene. See the [ImageGen guide](IMGGEN.md) for a sample prompt.

[How tracking works](ARCHITECTURE.md) · [Changelog](CHANGELOG.md)

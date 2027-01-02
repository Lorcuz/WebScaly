# WebScaly Privacy Policy

Last updated: 1 January 2027. Applies to WebScaly 0.4.1 and later versions. This update describes the optional feedback page that opens after WebScaly 0.8.7 or later is uninstalled.

WebScaly enhances video on your device, on websites you approve. It does not send your videos or browsing activity to the developer, run analytics, sell data or use cloud processing. You do not need an account.

## Information handled on your device

- **Website addresses and permissions.** WebScaly reads the current website after you open its popup or press a WebScaly keyboard shortcut, stores the website origins you approve and checks parent/embedded-player addresses to enforce your choices. It does not keep a log of your browsing history. Temporary tab and frame context may contain page addresses while the browser session is running.
- **Video content.** Decoded video frames and video dimensions are used locally for enhancement and comparison. Every few seconds a small thumbnail of the frame is analysed on your device to suggest an engine (for example, Anime4K for animation); it is discarded immediately. Frames are not uploaded or recorded. Audio and playback remain with the website.
- **Snapshots.** When you choose Snapshot, the current enhanced frame is saved as a PNG through Chrome's normal download, on your device only. WebScaly never takes snapshots on its own.
- **Settings.** Enhancement preferences (including each engine's own picture settings), the interface language, approved sites and presets are saved in the extension's local browser storage. They are not synced to a WebScaly account or a remote server.
- **Remembered embedded players.** When you allow a page and then its embedded player, WebScaly stores the two website origins as a pair (at most 100 pairs) in local extension storage, so the popup can show the player's step on your next visit. A pair is forgotten when either website is removed or its access is revoked. Pairs are not included in configuration exports.
- **Graphics card.** To warn about choices that are likely too heavy, and for the advice in Setup and Settings, WebScaly reads the graphics card name your browser reports. It is matched on your device; the result is kept in session storage until the browser closes, and which warnings you asked not to see again are kept in local extension storage. Neither is sent anywhere.
- **Diagnostics.** Current player state, processing timings, errors and browser/GPU capabilities can be displayed locally to help troubleshoot. Copy diagnostics places a short plain-text summary on your clipboard only when you ask; it leaves out website addresses, tab titles, browsing history and file paths. WebScaly does not send diagnostic reports automatically.
- **Battery state.** If you turn on Battery saver, WebScaly checks whether the device is charging so it can use lighter processing while unplugged. The charging state is not stored.
- **Interface language.** WebScaly reads Chrome's display language to show its interface in the same language, unless you choose another one in Settings. It is used only on your device.
- **Toolbar badge and shortcuts.** The per-tab badge reflects whether a video in that tab is being enhanced. Keyboard shortcuts are handled by Chrome and act only on the current tab.

WebScaly does not read passwords, cookies, authentication tokens, payment details, personal communications or unrelated form content to perform enhancement. It has no analytics, advertising integrations or remote executable code.

## Website access and the compatibility player

Website access is off by default. It is requested when you choose Add/Allow for a website, or once for all websites if you choose **Allow on all websites** in Setup or Settings → Websites. Before you allow or turn on a website, the popup states that WebScaly uses that website's address and video frames only to enhance its video, on your device, and that nothing is uploaded. An embedded player requires approval for both its origin and the parent website. Removing a website stops its enhancement and revokes the matching grants; overlapping broader grants may also be removed.

With access to all websites, Chrome shows its standard warning that WebScaly can read and change data on all websites. WebScaly still runs only on websites you turn on: its enhancement script is registered only for those websites, and it reads no page or video content anywhere else. Chrome also lets an extension with this access see the addresses of open tabs; WebScaly only compares them with the websites you turned on when access or your list of websites changes, and does not store or send them. Turning a website off stops its enhancement and keeps the access. Choosing **Ask for each website** asks Chrome to remove the access to all websites.

The optional compatibility player asks you to select a tab through Chrome's sharing dialog and select the video area. That display stream is processed locally and does not include audio. WebScaly does not record, upload or save it. Other visible tab content can be present in the shared image before you choose the video area. Stop sharing, close the compatibility player or remove source-site access to end processing. Browser security and protected-media restrictions remain in force.

## Storage, retention and your controls

Preferences, presets, approved site origins and remembered player pairs remain in local extension storage until you change/remove them or uninstall WebScaly. Session approval intents and tab/frame context are stored in session storage and cleared when the browser session ends. Temporary rendering frames and buffers are discarded as processing stops and resources are released; WebScaly keeps no video archive.

You can edit settings and remove website access in the interface. A configuration export is a local JSON file that includes your chosen settings and approved sites; you control whether to share or delete that file. Uninstalling removes the extension's storage, but does not delete files you exported yourself.

## After you uninstall: the optional feedback page

When you remove WebScaly 0.8.7 or later, Chrome opens https://webscaly.com/uninstall/ in a new tab. The address carries the WebScaly version and your browser's display language, and nothing else: no settings, website addresses, graphics card or identifier. WebScaly itself never sends data in the background; it only tells Chrome which page to open, and you can simply close it.

The form on that page is optional, and nothing is sent unless you press Send. A submission contains the WebScaly version and page language, and only what you add:

- the reasons and upscalers you tick, the website you name and the text you write;
- **if you tick the diagnostics box** (off by default): operating system, Chrome major version, processor threads, approximate memory, screen size and pixel ratio, and the graphics adapter your browser reports. The page shows you exactly what will be sent before you send it. It contains no browsing history, visited websites or tracking identifier;
- **if you paste one**, a diagnostics report you copied inside WebScaly;
- **if you enter one**, your email address, used only to reply or to follow up on your problem. Without it the submission carries nothing that says who you are, unless you write that in the text.

Feedback is used only to improve WebScaly and to troubleshoot bugs and performance. It is not sold, used for advertising or used to build profiles.

The page uses Cloudflare: Turnstile starts when the page opens and checks that a person is sending the form (Cloudflare receives technical request data, such as your IP address, to run that check and to protect the site), a Cloudflare Worker stores the submission in a Cloudflare D1 database, and Cloudflare's email service sends a copy to lorcuz@webscaly.com, a mailbox hosted by Zoho. No IP address or browser User-Agent string is stored with a submission.

Submissions are deleted from the database automatically after 90 days (Cloudflare's database recovery history can hold deleted entries for up to 30 days more). The email copy stays in the mailbox until it is deleted there. To have a submission deleted at any time, write to lorcuz@webscaly.com.

## Optional contact and donation services

GitHub, email, Discord and Ko-fi links open only when you choose them. **Support WebScaly on Ko-fi** opens ko-fi.com in a new tab; nothing is loaded from Ko-fi before that, and any payment is handled by Ko-fi and its payment providers under their own policies. WebScaly does not receive or store your payment information.

If you contact the maintainer, the email address or Discord identity, message and attachments you voluntarily send are received through that service and used to answer your request. Share only the details needed to resolve the issue. Public GitHub issue content is visible to others. The provider's privacy policy applies: [Zoho](https://www.zoho.com/privacy.html), [Discord](https://discord.com/privacy), [Ko-fi](https://more.ko-fi.com/privacy), and [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). WebScaly does not contact these services automatically for video enhancement.

## Limited use

WebScaly's use of information received through browser permissions is limited to its described video-enhancement, access-control and troubleshooting features. Information is not sold, used for advertising, used to determine creditworthiness, or transferred for unrelated purposes. The developer has no automatic access to locally processed videos or browsing information. WebScaly complies with the Chrome Web Store User Data Policy, including its Limited Use requirements.

## Changes and contact

This policy will be updated here if data handling changes. Privacy questions or requests relating to information you voluntarily sent for support or as feedback can be emailed to **lorcuz@webscaly.com**. The maintainer is **Lorenzo Gresio (Lorcuz)**.

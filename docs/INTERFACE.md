# Interface guide

This guide describes the current Nearby and workspace screens. It documents presentation and the user-visible meaning of status indicators; the security and protocol details remain in the main [README](../README.md) and [deployment guide](DEPLOYMENT.md).

## Shared visual language

The interface uses a dark monochrome palette: canvas `#0f1110`, surface `#171a18`, border `#272c29`, text `#eceee8`, muted text `#929b92`, and off-white primary accents. Green (`#6fcf97`) indicates real positive status such as online, synced, or verified. Amber and red are reserved for attention and errors. Layout and decorative motion use neutral colors.

Interactive controls retain visible keyboard focus. Dialogs and menus can be operated by keyboard, and motion is reduced when the operating system requests reduced motion.

## Nearby

The root route is a full-viewport discovery surface. Its transparent navigation sits above the animated discovery field. The local device is the visual anchor; discovered peers use smaller identity glyphs and are positioned around it. Three expanding ripples communicate presence. The local alias sits in a compact capsule at the bottom center, with a separate presence control and a network status caption.

Nearby presence is enabled by default when the screen opens. The user can turn visibility off from the local presence control. While visible, peers in the same server-assigned public-IP group can see the alias and public-key fingerprint. This is same-public-IP grouping, not LAN discovery; see [Anonymous Nearby discovery](../README.md#anonymous-nearby-discovery) for its limits and privacy model.

The right-edge **Open on another device** tab opens a side drawer with a QR code for the current page. The drawer is closed by default. The bottom-right prompt remains available to drop files or choose a nearby peer. Incoming file offers ask for explicit acceptance; completed transfers provide a download action, and active transfers can be cancelled through their controls.

At phone widths, navigation moves to a bottom bar, the discovery field and controls are repositioned to fit the viewport, and peer labels remain attached to their glyphs. The Nearby surface itself is fixed to the viewport to avoid page scrolling.

## Workspace

The workspace view groups its content into a title and action row, four summary tiles, a file list, and a right-hand panel. On desktop the right-hand panel orders **Direct transfers**, **Members**, then **Chat**. Chat uses the remaining column height; its message history scrolls inside the card and its composer stays at the bottom. At narrow widths, workspace sections use mobile navigation and the page can grow vertically to fit the selected content.

### Summary tiles

- **Files** shows the live file count and the size currently present on this device.
- **Online** shows connected workspace members against the workspace member count.
- **Synced** is the number of live files whose local copy matches the newest known version, divided by all live files. Its progress bar uses the same ratio. A file absent locally while no peer is online is waiting for a peer; it is not counted as synced. A transfer in progress is labelled as pulling. If every live file is present and matches, the subline reads **UP TO DATE**.
- **Changes · 7 days** summarizes workspace changes in the seven-day window. With no changes, it shows `0`, **NO CHANGES IN 7 DAYS**, and a faint sparkline. When changes exist, bars scale to the window maximum and today's bar uses the text color.

The sync denominator excludes deleted files. Empty workspaces have no live files, so the display treats the ratio as complete rather than showing a misleading `0/0`.

### Files and members

File rows show the file type, name, contributor/time/size metadata, and a right-aligned device or transfer state. A locally present file with no connected peer is marked with a green check and muted **On this device** label. Row menus remain discoverable on touch and become more prominent on desktop hover or keyboard focus.

Member rows show the member's role and one state: **YOU**, **VERIFIED**, **UNVERIFIED**, or **OFFLINE**. Offline rows are visually subdued. The deterministic geometric identity glyph is derived from the member fingerprint and is used consistently across nearby peers and workspace members.

### Chat and transfers

Workspace chat sends messages directly to connected verified members and does not store message history on the server. The empty state explains this in one short line. The send control is enabled when the composer has text and a verified connection is available; Enter sends the message.

Direct file transfers are peer-to-peer. Sending requires a connected eligible member, and each incoming offer must be accepted or declined. Active transfers can be cancelled; completed incoming files can be downloaded. The transfer card appears above Members on desktop so transfer activity is available without pushing it below the member and chat cards.

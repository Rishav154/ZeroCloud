import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy Policy | ZeroCloud",
  description: "How ZeroCloud handles account, workspace, and Nearby data.",
};

export default function PrivacyPage() {
  return (
    <main className="zc-page zc-legal-page">
      <header className="zc-page-heading zc-legal-heading">
        <div><p className="zc-eyebrow">ZEROCLOUD · LEGAL</p><h1>Privacy policy</h1></div>
        <p className="zc-legal-updated">Effective: [add date]</p>
      </header>
      <p className="zc-legal-lead">This draft explains how ZeroCloud handles information when you use its Nearby discovery and encrypted collaboration features. Replace the bracketed operator and contact details, confirm the operational details, and set the effective date before publication.</p>

      <section><h2>1. Who operates ZeroCloud</h2><p>ZeroCloud is operated by <strong>[legal name of operator]</strong> (“ZeroCloud,” “we,” “us”). For privacy questions or requests, contact <a href="mailto:[privacy contact email]">[privacy contact email]</a> at <strong>[postal address, if required]</strong>.</p></section>
      <section><h2>2. Information we handle</h2>
        <ul>
          <li><strong>Account information.</strong> If you register with a password, we process your email address, display name, password-derived authentication material, and account security data. We do not receive your raw password. If you use Google sign-in, Google supplies your account identifier, verified email, and profile name; ZeroCloud does not store Google access or refresh tokens.</li>
          <li><strong>Identity and encrypted backups.</strong> Your browser creates a public identity and an encrypted backup of its private key. The service stores the public identity and backup ciphertext. It does not receive the private key or the password-derived backup key.</li>
          <li><strong>Workspace records.</strong> We store membership and role information, invite status and expiry, key versions, wrapped workspace keys, and encrypted workspace names. Workspace names, keys, and files are encrypted in your browser. We cannot read workspace files or names from the stored ciphertext.</li>
          <li><strong>Nearby discovery.</strong> While Nearby is enabled, the relay processes your alias, public-key fingerprint, connection state, and signaling messages in memory to connect peers in a group based on public IP address. The relay uses the source IP to assign that group and apply connection limits. The project’s current implementation does not persist this Nearby IP or log it. Nearby grouping is not LAN discovery.</li>
          <li><strong>Network and service data.</strong> The API uses IP-based rate limits, and infrastructure may process network and request data to deliver, secure, and troubleshoot the service. <strong>[Confirm hosting, proxy, analytics, error-monitoring, and log practices, including retention, before publication.]</strong></li>
          <li><strong>Information you exchange.</strong> Nearby text, workspace chat, and files are sent directly between connected browsers and are not stored as message or file content by the ZeroCloud application server. Chat history is not stored on the server. Your device and the other participants may retain copies. Workspace metadata and encrypted file metadata used for syncing may be shared among workspace members.</li>
        </ul>
      </section>
      <section><h2>3. How we use information</h2><p>We use information to provide accounts, restore your encrypted identity, operate discovery and signaling, coordinate workspace membership and synchronization, protect the service from abuse, and respond to support or legal requests. We do not sell personal information or use workspace content for advertising.</p></section>
      <section><h2>4. Encryption and its limits</h2><p>File content and workspace secrets are encrypted in your browser before being sent to our service or another participant. Nearby and workspace transfers use peer-to-peer connections where available, with signaling used to establish connections. Depending on network conditions, traffic may use relay infrastructure. Encryption does not protect information after it is decrypted on your device or a recipient’s device, from a compromised device or browser, or from a malicious application update. Anyone you invite or connect with may copy or disclose information they can access.</p></section>
      <section><h2>5. Service providers and disclosures</h2><p>We may use hosting, database, network relay, and authentication providers to operate ZeroCloud. <strong>[Name the providers and link to their privacy notices.]</strong> We may disclose information when necessary to comply with law, protect users or the service, investigate abuse, or complete a business transfer, subject to applicable law.</p></section>
      <section><h2>6. Retention and deletion</h2><p>Account, membership, invite, and encrypted backup records are kept while needed to provide the service. Nearby presence and relay state are temporary and held in server memory while connections are active. When an account or workspace is deleted, associated records should be removed under the service’s deletion process. <strong>[Specify retention periods for backups, database records, backups, and operational logs; describe deletion timing and account deletion procedure.]</strong> Information may remain in encrypted backups for a limited period.</p></section>
      <section><h2>7. Your choices and rights</h2><p>You can edit your Nearby alias, turn off Nearby visibility, manage workspace invitations and membership, sign out, or remove your identity from the current browser. Clearing browser storage can remove local identity and device data. Depending on where you live, you may have rights to access, correct, export, or delete personal information or object to certain processing. Contact <a href="mailto:[privacy contact email]">[privacy contact email]</a> to make a request. We may need to verify your identity.</p></section>
      <section><h2>8. Children</h2><p>ZeroCloud is not designed for children under <strong>[set minimum age based on applicable law]</strong>, and we do not knowingly collect their personal information.</p></section>
      <section><h2>9. International processing and changes</h2><p>Your information may be processed in countries where we or our providers operate. We will update this page when our practices materially change and revise the effective date above. Where required, we will provide additional notice or obtain consent.</p></section>
      <section><h2>10. Contact and complaints</h2><p>Contact <a href="mailto:[privacy contact email]">[privacy contact email]</a> or <strong>[postal address]</strong>. You may also have the right to complain to your local data protection authority.</p></section>
      <aside className="zc-legal-draft-note"><strong>Publication checklist:</strong> Fill in operator identity, contact details, service providers, retention and deletion practices, applicable age limit, and effective date. Have counsel review this draft for the jurisdictions where ZeroCloud is offered.</aside>
    </main>
  );
}

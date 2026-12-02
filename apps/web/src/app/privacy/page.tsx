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
        <p className="zc-legal-updated">Effective: 30 November 2026</p>
      </header>
      <p className="zc-legal-lead">This policy explains how ZeroCloud handles information when you use its Nearby discovery and encrypted collaboration features.</p>

      <section><h2>1. Who operates ZeroCloud</h2><p>ZeroCloud is operated by <strong>Rishav Prasad</strong> (“ZeroCloud,” “we,” “us”) in India. For privacy questions or requests, email <a href="mailto:rishav15045@gmail.com">rishav15045@gmail.com</a>.</p></section>
      <section><h2>2. Information we handle</h2>
        <ul>
          <li><strong>Account information.</strong> If you register with a password, we process your email address, display name, password-derived authentication material, and account security data. We do not receive your raw password. If you use Google sign-in, Google supplies your account identifier, verified email, and profile name; ZeroCloud does not store Google access or refresh tokens.</li>
          <li><strong>Identity and encrypted backups.</strong> Your browser creates a public identity and an encrypted backup of its private key. The service stores the public identity and backup ciphertext. It does not receive the private key or the password-derived backup key.</li>
          <li><strong>Workspace records.</strong> We store membership and role information, invite status and expiry, key versions, wrapped workspace keys, and encrypted workspace names. Workspace names, keys, and files are encrypted in your browser. We cannot read workspace files or names from the stored ciphertext.</li>
          <li><strong>Nearby discovery.</strong> While Nearby is enabled, the relay processes your alias, public-key fingerprint, connection state, and signaling messages in memory to connect peers in a group based on public IP address. The relay uses the source IP to assign that group and apply connection limits. The project’s current implementation does not persist this Nearby IP or log it. Nearby grouping is not LAN discovery.</li>
          <li><strong>Network and service data.</strong> The API uses IP-based rate limits. Our application logs request identifiers, methods, sanitized paths, response status, and network address information for service operation and troubleshooting. Query strings are removed from logged paths and sensitive fields are redacted. ZeroCloud uses Vercel and Render for hosting and Neon for its database. We have not confirmed provider processing regions or retention periods for operational logs.</li>
          <li><strong>Information you exchange.</strong> Nearby text, workspace chat, and files are sent directly between connected browsers and are not stored as message or file content by the ZeroCloud application server. Chat history is not stored on the server. Your device and the other participants may retain copies. Workspace metadata and encrypted file metadata used for syncing may be shared among workspace members.</li>
        </ul>
      </section>
      <section><h2>3. How we use information</h2><p>We use information to provide accounts, restore your encrypted identity, operate discovery and signaling, coordinate workspace membership and synchronization, protect the service from abuse, and respond to support or legal requests. We do not sell personal information or use workspace content for advertising.</p></section>
      <section><h2>4. Encryption and its limits</h2><p>File content and workspace secrets are encrypted in your browser before being sent to our service or another participant. Nearby and workspace transfers use peer-to-peer connections where available, with signaling used to establish connections. Depending on network conditions, traffic may use relay infrastructure. Encryption does not protect information after it is decrypted on your device or a recipient’s device, from a compromised device or browser, or from a malicious application update. Anyone you invite or connect with may copy or disclose information they can access.</p></section>
      <section><h2>5. Service providers and disclosures</h2><p>ZeroCloud uses Vercel and Render for hosting and Neon for its database. Google provides account authentication when you choose Google sign-in. We have not confirmed the regions in which these providers process or store information. We may disclose information when necessary to comply with law, protect users or the service, investigate abuse, or complete a business transfer, subject to applicable law.</p></section>
      <section><h2>6. Retention and deletion</h2><p>Account and workspace records are retained until you request deletion. To request deletion, email <a href="mailto:rishav15045@gmail.com">rishav15045@gmail.com</a>. We will process the request and delete the account and workspace records from active systems in less than 48 hours. Once deleted, the account cannot be restored through ZeroCloud. Nearby presence and relay state are temporary and held in server memory while connections are active. Retention periods for operational logs and provider backups have not been confirmed, so copies may remain in those systems after deletion from active systems.</p></section>
      <section><h2>7. Your choices and rights</h2><p>You can edit your Nearby alias, turn off Nearby visibility, manage workspace invitations and membership, sign out, or remove your identity from the current browser. The browser stores identity keys in IndexedDB and session information in local storage so sign-in is shared across tabs. Signing out revokes the account session; clearing browser storage can remove local identity and session data. Depending on where you live, you may have rights to access, correct, export, or delete personal information or object to certain processing. Contact <a href="mailto:rishav15045@gmail.com">rishav15045@gmail.com</a> to make a request. We may need to verify your identity.</p></section>
      <section><h2>8. Children</h2><p>ZeroCloud does not set a separate minimum age. If you are under 18, use the service only with verifiable parental or guardian consent wherever applicable law requires it.</p></section>
      <section><h2>9. International processing and changes</h2><p>Your information may be processed in countries where we or our providers operate. We will update this page when our practices materially change and revise the effective date above. Where required, we will provide additional notice or obtain consent.</p></section>
      <section><h2>10. Contact and complaints</h2><p>Contact Rishav Prasad at <a href="mailto:rishav15045@gmail.com">rishav15045@gmail.com</a>. You may also have the right to complain to the relevant data protection authority.</p></section>
    </main>
  );
}

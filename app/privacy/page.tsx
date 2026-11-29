import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy · OakAttest",
  description:
    "How an OakAttest deployment handles personal information under the Privacy Act 1988 and the Australian Privacy Principles.",
};

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 text-slate-950">
      <h1 className="text-3xl font-semibold tracking-tight text-slate-900">Privacy Policy</h1>
      <div className="mt-6 space-y-4 text-sm leading-6 text-slate-800">
        <p>
          This Privacy Policy describes how personal information is handled in this OakAttest
          deployment (<strong>we</strong>, <strong>us</strong> or <strong>our</strong>) under
          the Privacy Act 1988 (Cth) and the Australian Privacy Principles.
        </p>
        <p>
          OakAttest is open-source, self-hosted assessment software. Each organisation operating
          an OakAttest instance is responsible for its own deployment configuration, data
          residency, subprocessors, and privacy notices.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">
          1. What information is collected?
        </h2>
        <p>
          The kind of Personal Information collected depends on how you use the product. It may
          include: name, email address, organisation, role, authentication identifiers,
          tenant and workspace records, engagement, assessment, evidence files and metadata,
          findings, assessor notes, export records, audit logs (user ID, tenant or workspace
          ID, action, resource, timestamp, IP address and user agent where available), and
          support correspondence.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">2. Types of information</h2>
        <p>
          The Privacy Act 1988 (Cth) defines Personal Information and Sensitive Information.
          Personal Information is information or an opinion about an identified individual
          or an individual who is reasonably identifiable, whether true or not, and whether
          recorded in a material form or not. Sensitive Information includes racial or
          ethnic origin, political opinions, religious or philosophical beliefs, membership
          of a trade union or other professional body, criminal record or health
          information. OakAttest does not ask you to provide Sensitive Information as a condition
          of using the platform. Evidence or notes that a customer or assessor uploads may already
          contain it.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">
          3. How Personal Information is collected
        </h2>
        <p>
          Personal Information is collected whenever you input it into OakAttest or provide it
          to the deployment operator. Essential session cookies are used to keep you signed in.
          Information is generally collected directly from you, or from a tenant administrator
          who invites you to an organisation or engagement.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">4. Purpose of collection</h2>
        <p>
          Personal Information is collected to operate OakAttest, provide support, secure the
          service, maintain auditability, produce exports you request, and meet legal,
          accounting and record-keeping obligations. Your deployment operator manages any
          configured infrastructure providers (such as database, object storage, email delivery,
          or AI providers) and can confirm the active list on request.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">
          5. Security, access and correction
        </h2>
        <p>
          OakAttest includes technical safeguards to help protect Personal Information from
          unauthorised access, misuse, modification or disclosure, including tenant scoping,
          role-based access controls, append-only audit logging, private evidence storage,
          encryption in transit, and controlled downloads. Retention follows the
          organisation&apos;s tenant and assessment settings, support obligations, legal hold,
          and applicable law.
        </p>
        <p>
          You may ask your deployment administrator or tenant owner for access to the Personal
          Information held about you, or request correction or deletion of information not
          required to be kept.
        </p>
        <p>
          If an eligible data breach occurs (unauthorised access, disclosure or loss of
          personal information that is likely to result in serious harm), the deployment
          operator is responsible for notifying affected individuals and the Office of the
          Australian Information Commissioner as required by the Notifiable Data Breaches scheme.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">6. Complaint procedure</h2>
        <p>
          If you have a complaint concerning the manner in which your Personal Information is
          handled, please contact your deployment administrator first. If you remain
          dissatisfied, you may refer the matter to the Office of the Australian Information
          Commissioner at{" "}
          <a className="underline" href="https://www.oaic.gov.au/privacy/privacy-complaints">
            https://www.oaic.gov.au/privacy/privacy-complaints
          </a>{" "}
          or by phone on 1300 363 992.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">7. Overseas transfer</h2>
        <p>
          Data residency and cross-border disclosure depend on where the deployment operator
          hosts OakAttest and any configured external services. Where Personal Information is
          handled outside Australia, the operator must take reasonable steps to ensure the
          recipient handles it consistently with the Australian Privacy Principles.
        </p>

        <h2 className="pt-2 text-lg font-semibold text-slate-900">
          8. Privacy enquiries
        </h2>
        <p>
          For privacy enquiries about data held in this instance, contact your organisation or
          deployment administrator. For security vulnerabilities in the OakAttest software itself,
          report them via{" "}
          <a
            className="underline"
            href="https://github.com/jusso-dev/OakAttest/security/advisories/new"
          >
            GitHub Security Advisories
          </a>
          .
        </p>
        <p>
          <Link className="underline" href="/signin">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}

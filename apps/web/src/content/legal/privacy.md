# Privacy Policy

Version 2026-12-21-draft. **Draft for legal review: not yet approved by a lawyer.**

This policy explains how VEYRA [legal entity to be completed] ("VEYRA", "we") handles personal data in connection with VEYRA Marketing (the "Service"). It covers two groups of people differently:

- **Users**: people who sign up for or are invited to the Service, and people who contact us. For their data, VEYRA is the controller (the "data fiduciary" under India's DPDP Act).
- **Marketing contacts**: people whose details our customers store in the Service and to whom they send messages. For their data, the customer is the controller and VEYRA is its processor, under the [Data Processing Agreement](/legal/dpa). Contacts who want to know what a sender holds about them, or to object, should contact that sender; every marketing email has an unsubscribe link and a link to the sender's preferences page.

## 1. Data about users

| What | Why | Basis (where the GDPR applies) |
|---|---|---|
| Name, work email, password (stored only as a one-way hash) | Create and secure the account | Contract |
| Two-step verification secret (encrypted) and recovery codes (hashed) | Protect the account | Contract; legitimate interest in security |
| Sign-in sessions, IP address and browser at sign-in, failed sign-in counts | Keep accounts safe, detect misuse | Legitimate interest in security |
| Organization memberships, roles and the actions a user takes (audit log) | Run the Service, show customers who changed what | Contract; legitimate interest |
| Acceptance of these documents (version, time, hashed IP address, browser) | Record what was agreed | Legal obligation; contract |
| Messages to support | Answer them | Legitimate interest |

We do not sell personal data and do not use user or contact data for advertising.

## 2. Data customers store about their contacts (VEYRA as processor)

Customers may store contact details (email, phone, name, company, location, custom fields), consent and subscription records, list and segment memberships, form submissions, email activity (delivered, opened, clicked, bounced, unsubscribed), and website activity collected by the customer's tracking snippet. We process this only on the customer's instructions, as set out in the DPA.

## 3. Cookies and similar technologies

- **The VEYRA Marketing app** uses only strictly necessary cookies: a session cookie and a security (CSRF) cookie. No analytics or advertising cookies.
- **Landing pages** count visitors without cookies, using a hash of the visit's IP address and browser that changes every day and is deleted after the day.
- **Emails** sent by customers may contain tracked links and, if the customer switches it on, an open-tracking image. Click tracking records which link was clicked; opens are approximate.
- **The website tracking snippet** that customers can install on their own websites asks for consent by default (or follows the customer's consent mode) and respects Global Privacy Control and Do Not Track signals. The customer is responsible for its own cookie banner and notice.

## 4. Where data is stored and who processes it

The Service is hosted by Amazon Web Services in the Asia Pacific (Mumbai) region, India. Data is transferred outside the customer's country where its users or contacts are located elsewhere. For transfers from the EU, UK or Switzerland we will rely on [Standard Contractual Clauses / other mechanism to be confirmed by counsel].

Current sub-processors:

| Sub-processor | Purpose | Location |
|---|---|---|
| Amazon Web Services | Hosting, database, file storage, email delivery (Amazon SES) | India (ap-south-1) |
| [Error monitoring provider, if enabled: Sentry] | Error reports with personal data removed | [To be confirmed] |
| [Status page provider] | Public service status (no customer data) | [To be confirmed] |
| Anthropic (only if a customer uses the optional writing assistant, which is off until approved) | Suggests wording for a draft; receives only the draft text and brand name, never contacts | [To be confirmed] |

We will give notice before adding a sub-processor, as the DPA describes.

## 5. How long we keep data

[To be confirmed against the retention jobs before approval.] Planned defaults: user accounts until deleted; audit logs 2 years; sign-in sessions until they expire or are revoked; test emails and test text messages 7 days; data exports 7 days; email activity 13 months (summary counts kept); consent proof for 3 years after a contact is erased, with the identifier hashed. When an organization is deleted, its data is purged after a 30-day grace period.

## 6. Security

Data is encrypted in transit; secrets such as two-step verification keys, DKIM keys and webhook secrets are encrypted at rest; every customer's data is separated in the database by row-level security; access is logged. See our security overview [to be published].

## 7. Your rights

Depending on where you live (for example the GDPR, the UK GDPR, India's DPDP Act, California's CCPA/CPRA, Brazil's LGPD), you may have the right to access, correct, delete or port your data, to object to or restrict processing, to withdraw consent, and to complain to a regulator. Users can change their details in the app and ask us at [privacy contact to be completed]. Under the DPDP Act you may also nominate another person to exercise your rights. Contacts of our customers should contact the sender first; we help customers answer such requests.

## 8. Children

The Service is for businesses and is not directed to children.

## 9. Changes

We will post changes here and tell users of material changes. Each version is dated.

## 10. Contact

[Privacy contact, grievance officer (DPDP Act) and EU/UK representative, if required, to be completed.]

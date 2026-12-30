# Security Policy

## Supported Versions

Security fixes are prioritized for the latest maintained version on the default branch. Older releases may not receive security updates.

## Reporting a Vulnerability

Please do not publish exploitable vulnerability details, credentials, access tokens, private URLs, personal data, or proof-of-concept payloads in a public issue.

Use GitHub's **Private vulnerability reporting** or a **private security advisory** for this repository if that feature is enabled. If it is unavailable, contact the repository owner privately through GitHub and include:

- A concise description and affected version or commit.
- The impact and prerequisites.
- Reproduction steps that do not expose real credentials or third-party data.
- Any suggested mitigation.

Allow reasonable time for investigation and a fix before public disclosure. Do not test against systems or data that you do not own or have explicit permission to assess.

## Secret Handling

- Never commit API keys, passwords, access tokens, private keys, production URLs containing credentials, or personal data.
- Revoke and rotate any secret that may have been exposed; deleting it from the latest commit does not invalidate it or remove it from Git history.
- Redact sensitive values from logs, screenshots, bug reports, and support requests.

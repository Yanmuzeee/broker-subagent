# Security

See the [Broker security notes](packages/broker/SECURITY.md) for what Broker sends to model providers, how it handles credentials and local permissions, what its hooks store, and what remains in the Broker data directory.

## Reporting a vulnerability

Report security issues through this repository's [GitHub security advisories](https://github.com/Yanmuzeee/broker-subagent/security/advisories) when private vulnerability reporting is enabled. If private reporting is unavailable, do not include sensitive details in a public issue; describe the problem in general terms and ask the maintainers for a private channel.

Never post secrets, API keys, tokens, request headers, unredacted configuration, or private source in an issue, pull request, or advisory. If a credential may have been exposed, revoke or rotate it with the provider first.

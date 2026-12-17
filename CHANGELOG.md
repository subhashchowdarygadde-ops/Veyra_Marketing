# Changelog

All notable changes to VEYRA Marketing. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- Accepted product-owner decisions D-01 (AWS Mumbai `ap-south-1`, region-independent design), D-02 (VEYRA Sales TypeScript stack wherever practical, no Sales code dependency) and D-03 (Brands in v1, no workspaces, extensible model). Updated the blueprint, ADR-0002, ADR-0003, ADR-0011, architecture, database design, deployment, global readiness, roadmap and progress tracker.

- Accepted D-04 to D-11 as recommended (launch after Phase 4, SES, own editor with a 4-week time-box, Sentry, billing by marketable contacts, metering before billing, domains, Sales requests at Phase 7). ADR-0009 and ADR-0010 are now Accepted.

### Added
- ADR-0012: Brands now, workspaces later, with brand isolation (composite foreign keys, brand access on memberships and API keys).
- PLT-11 and PLT-12 requirements for default brands and brand isolation.
- EU region plan (`docs/deployment/EU_REGION_PLAN.md`).

### Added
- Phase 0 blueprint: product vision, competitor analysis, requirements, information architecture, technical architecture and ADRs 0001–0011, module catalogue, database design, design-system direction, API conventions, event catalogue, VEYRA integration contract, security and global readiness, hosting and cost estimates, testing strategy, roadmap, open decisions and progress tracker.

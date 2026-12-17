# ADR-0001: Modular monolith with three deployables

Status: **Proposed** (17 Dec 2026)

**Context.** The brief asks for maintainability first and warns against premature microservices [§19]. Marketing has two very different workloads: interactive (UI/API) and bulk asynchronous (sending, journeys, imports, rollups). A slow campaign must never block ordinary requests [§38].

**Options.** (a) One process doing everything (as VEYRA Sales does with in-process timers). (b) Modular monolith, one codebase, separate *web*, *api* and *worker* processes. (c) Microservices per domain.

**Decision.** (b). One repository and one set of modules; three deployables built from it. The public runtime (tracking, forms, pages) is a route group and module that can be split into a fourth deployable without code moves when its traffic profile demands it.

**Reasoning.** Separating the worker isolates bulk load and lets it scale on queue depth, while keeping one transactional database and one domain model. Microservices would add network contracts, distributed transactions and operational cost with no current requirement.

**Trade-offs.** Module boundaries must be enforced by tooling, not by the network: lint rules for imports and table ownership checks in tests.

**Consequences.** `apps/worker` exists from Phase 1. Module public interfaces (`index.ts`) are the only cross-module import path. Extraction criteria for a future service: independent scaling need that the worker split cannot satisfy, or a separate team owning it.

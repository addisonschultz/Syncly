---
title: "Workspace health dashboards and webhook replay"
---

_Version 2.7.0_

### Added

* Added workspace health dashboards for sync success rate, latency, and failed jobs.
* Added webhook replay controls for failed outbound events.

### Updated

* Reduced default sync lag for high-priority records.
* Improved audit logs with actor, source, and retry metadata.

### Fixed

* Fixed duplicate contact creation during concurrent imports.
* Fixed delayed status updates for long-running sync jobs.

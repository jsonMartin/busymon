# Design

## Scope

This change covers setup diagnosis and the next catalog controls check. CI coverage uses the repository hygiene workflow and its separate follow-up.

## Firmware boundary

Check the target firmware's app inventory and version endpoints against its `/openapi.yaml`. If the endpoints cannot establish compatibility or reachability, use the USB Apps tab and live readings as manual checks.

## Open issue

The process check can count the running `doctor` invocation as a companion service and suppress the manual-start instruction. This remains unresolved.

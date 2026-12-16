# Hide idle widgets

## Why

An idle widget takes space from active graphs. Memory pressure can be normal even when most RAM is in use.

## What Changes

Replace the local Auto GPU prototype with an optional visibility choice per widget type. Preserve existing pages and settings by default.

## Capabilities

### New Capabilities

- `widget-visibility` adapts configured column layouts to sustained activity.

## Impact

Only the Bar settings, sampling and page rendering change. No companion, protocol or alert changes are required.

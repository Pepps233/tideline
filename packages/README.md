# Packages

This directory contains shared workspace packages for Tideline services and apps.
Packages keep clear boundaries and expose contracts through explicit public entry points.

`core` contains the SQLite context store and compaction engine (decay, render, search, clustering).
`proxy` contains the local reverse proxy that sits in front of the Anthropic/OpenAI APIs and rewrites outgoing requests using `core`.
`cli` contains setup commands that point Codex and Claude Code at the proxy, such as `tideline-context install codex`.

The remaining package directories are placeholders for later service boundaries.

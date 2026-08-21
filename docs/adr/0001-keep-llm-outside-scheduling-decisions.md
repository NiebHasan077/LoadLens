# Keep the LLM outside scheduling decisions

- **Status:** Superseded by ADR 0003
- **Date:** 2026-08-10

LoadLens uses deterministic code to calculate conflicts, capacity, priority order, placement, and feasibility, while Claude is limited to parsing editable task drafts and explaining structured results. This boundary trades some conversational flexibility for reproducibility, testability, graceful operation without the API, and protection against hallucinated durations or silent schedule changes.

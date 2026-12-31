# content-drafts Specification

## Purpose

Help operators turn a brief into editable Threads text and review it before saving a draft.

## Requirements

### Requirement: REQ-DRAFT-001 Generate an editable draft suggestion

The editor SHALL accept a brief and a language, display a valid Threads text suggestion, and save the edited text as a draft when the operator explicitly saves. Generation SHALL preserve the selected account and existing editor contents until the operator applies the suggestion.

Refs: REQ-POST-001

#### Scenario: SCN-DRAFT-001-1 Review and save generated text

- **WHEN** an operator generates a suggestion, applies it, edits it, and saves
- **THEN** the draft contains the edited text and the selected account

#### Scenario: SCN-DRAFT-001-2 Handle a generation failure

- **WHEN** the provider times out or returns invalid text
- **THEN** the editor reports the failure and preserves the operator's work

#### Scenario: SCN-DRAFT-001-3 Stop at a suggestion

- **WHEN** an operator generates a suggestion without saving it
- **THEN** the suggestion remains in the editor and no draft, schedule, or publishing job is created

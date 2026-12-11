# session/fork

## POST /api/session/{sessionID}/fork

Create a child session with this session's history before a message. Omit before to copy the full history. Set directory to place the fork in another directory, resolved relative to the session's directory.

Body:
- `before?: string`
- `directory?: string`

Returns: `{ data: Session.Info }`

## Types

- `Session.Info`: `{ id, parentID, fork, projectID, agent, model, cost, tokens, outcome, time, title, roots, subpath, metadata, permissions, revert, location }`

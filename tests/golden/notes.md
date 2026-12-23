# Rust

## 1. Ownership

Ownership prevents double frees.

### How ownership works

Each value has exactly one owner at a time.

### Examples

**Moving a String**

```
let a = String::from("hi"); let b = a; // a can no longer be used
```

**Key points**

- Moves transfer ownership.

```mermaid
flowchart LR
  A[value] --> B[owner]
```

_Ownership move_

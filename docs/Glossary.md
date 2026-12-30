# Glossary

## What it is

The words these docs use for the computers tempestas runs on and the places they run in. They are
defined here and nowhere else, so another doc uses a word rather than explaining it again.

## The words

| Word           | What it means                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Controller** | A leader or a follower: a computer at a site that runs the server. It is the word a grower sees. A controller usually runs an agent too, for its own relays and sensors.                                 |
| **Host**       | Anything the dashboard talks to: a hub, a leader or a follower.                                                                                                                                          |
| **Agent**      | What only exposes relays and sensors. A computer that runs nothing but an agent is called an agent, not a controller, and so is a Pico.                                                                  |
| **Machine**    | The physical computer. Use it only for the computer itself, such as its operating system, packages, disk or WiFi, or for something being added before it matters whether it is a controller or an agent. |
| **Site**       | One system with one leader. Buildings that share a leader are zones of one site.                                                                                                                         |

## Choosing one

- **Use a name when there is one.** "The leader", "the follower" or "taldain" says more than "the
  controller".
- **A node is not one of these.** It is what announces itself to the broker, as
  [Nodes](Infrastructure/Nodes.md) describes.
- **A host name, or the host in an address, keeps its ordinary meaning**, whatever kind of machine
  answers to it.
- **A name in the code is quoted as it is**, whatever word it uses: a button, a command, a file, an
  API path or an identifier.

## When to update this file

- One of these words changes meaning, or the docs need a new word for something tempestas runs on

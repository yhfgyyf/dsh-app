These files implement the Computer Use preview transport from DeepSeek Harness
[dsh-v0.4.1-alpha.1](https://github.com/deepseek-ai/deepseek-harness/tree/c66d0951286d8351e85186dc50d660ae2703ba4c).
The MIT notice is included in LICENSE. Only the texture channel, native transport,
receiver and their build support are included. The app uses the published plugins
and their own UI. The local adapters retain just the three IPC names and the host
channel type, resolve host types locally, use the CommonJS bundle location in Main
and build the native addons under the independent runtime directory.

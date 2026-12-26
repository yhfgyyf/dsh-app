These files implement the Computer Use preview transport from DeepSeek Harness
[dsh-v0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4).
The MIT notice is included in LICENSE. Only the texture channel, native transport,
receiver and their build support are included. The app uses the published plugins
and their own UI. The local adapters retain just the three IPC names and the host
channel type, resolve host types locally, use the CommonJS bundle location in Main
and build the native addons under the independent runtime directory.

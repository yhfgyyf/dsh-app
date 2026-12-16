These files implement the Computer Use preview transport from DeepSeek Harness
[dsh-v0.3.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/3c8592f5417a5cb74e52832ac656260f3a3b58ee).
The MIT notice is included in LICENSE. Only the texture channel, native transport,
receiver and their build support are included. The app uses the published plugins
and their own UI. The local adapters retain just the three IPC names and the host
channel type, resolve host types locally, use the CommonJS bundle location in Main
and build the native addons under the independent runtime directory.

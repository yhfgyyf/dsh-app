// One Chrome Native Messaging connection. No shell or console is created.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <wchar.h>

#define ORIGIN L"chrome-extension://aaolngmaabbdffggmiihabclplofakim/"
static wchar_t node[32768], data[32768], command[32768];

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR args, int show) {
  (void)instance; (void)previous; (void)args; (void)show;
  int argc = 0;
  LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (!argv || argc < 2 || wcscmp(argv[1], ORIGIN) != 0) return 2;
  LocalFree(argv);

  DWORD n = GetModuleFileNameW(NULL, node, 32768);
  if (!n || n > 32600) return 3;
  wchar_t *last = wcsrchr(node, L'\\');
  if (!last) return 3;
#ifdef ASK_DSH_PLUGIN
  // The CLI may live outside the desktop installation. Resolve the executable
  // from our own private directory, never PATH or a browser-supplied argument.
  lstrcpyW(last + 1, L"node.path");
  HANDLE file = CreateFileW(node, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (file == INVALID_HANDLE_VALUE) return 3;
  DWORD bytes = 0;
  BOOL ok = ReadFile(file, data, sizeof(data) - sizeof(wchar_t), &bytes, NULL);
  CloseHandle(file);
  if (!ok || bytes < 10 || bytes % 2 || (bytes / 2) + n > 32500) return 3;
  data[bytes / 2] = 0;
  if (wcslen(data) != bytes / 2 || data[1] != L':' || data[2] != L'\\' || wcschr(data, L'"')) return 3;
  lstrcpyW(last + 1, L"native.cjs");
  if (swprintf(command, 32768, L"\"%ls\" \"%ls\" " ORIGIN, data, node) < 0) return 3;
  LPCWSTR executable = data;
#else
  lstrcpyW(last + 1, L"node.exe");
  DWORD d = GetEnvironmentVariableW(L"DSH_DESKTOP_DATA_DIR", data, 32768);
  if (!d) {
    d = GetEnvironmentVariableW(L"APPDATA", data, 32768);
    if (!d || d > 32600) return 3;
    lstrcatW(data, L"\\DSH Desktop");
  }
  if (d > 32600 || n + d > 32500 || wcschr(data,L'"')) return 3;
  if (swprintf(command, 32768, L"\"%ls\" \"%ls\\core\\ask-dsh\\native.cjs\" " ORIGIN, node, data) < 0) return 3;

  LPCWSTR executable = node;
#endif
  STARTUPINFOW si = {0};
  PROCESS_INFORMATION pi = {0};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;
  si.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  if (!SetHandleInformation(si.hStdInput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) ||
      !SetHandleInformation(si.hStdOutput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) return 4;
  if (!CreateProcessW(executable, command, NULL, NULL, TRUE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) return 5;
  CloseHandle(pi.hThread);
  DWORD status = 6;
  if (WaitForSingleObject(pi.hProcess, INFINITE) == WAIT_OBJECT_0) GetExitCodeProcess(pi.hProcess, &status);
  else TerminateProcess(pi.hProcess, 6);
  CloseHandle(pi.hProcess);
  return (int)status;
}

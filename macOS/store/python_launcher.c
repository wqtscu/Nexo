#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

// Stable CPython APIs. The store runtime is pinned to Python 3.12.
extern wchar_t *Py_DecodeLocale(const char *, size_t *);
extern void Py_SetPythonHome(const wchar_t *);
extern void PyMem_RawFree(void *);
extern int Py_BytesMain(int, char **);

int main(int argc, char **argv) {
    char invoked[PATH_MAX], executable[PATH_MAX], runtime_home[PATH_MAX];
    uint32_t size = sizeof(invoked);
    if (_NSGetExecutablePath(invoked, &size) != 0 || !realpath(invoked, executable)) {
        fputs("Unable to locate the bundled Python launcher.\n", stderr);
        return 1;
    }
    char *name = strrchr(executable, '/');
    if (!name) return 1;
    *name = '\0';
    char *directory = strrchr(executable, '/');
    if (!directory || strcmp(directory + 1, "Helpers") != 0) return 1;
    *directory = '\0';

    int length = snprintf(runtime_home, sizeof(runtime_home),
        "%s/Resources/voltfigure-core/runtime/darwin-arm64/python", executable);
    if (length < 0 || (size_t)length >= sizeof(runtime_home)) return 1;

    // An explicit home also applies to the isolated (-I) launch used by workers.
    wchar_t *home = Py_DecodeLocale(runtime_home, NULL);
    if (!home) return 1;
    Py_SetPythonHome(home);
    int status = Py_BytesMain(argc, argv);
    PyMem_RawFree(home);
    return status;
}

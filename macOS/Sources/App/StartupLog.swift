import Foundation
import os

// Shared with the headless presentation tests, which supply their own entry point.
let startupLog = Logger(subsystem: Bundle.main.bundleIdentifier ?? "studio.voltfigure.native", category: "Startup")

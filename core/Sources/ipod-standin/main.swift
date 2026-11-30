import Foundation
import IpabsCore

// Sets up a folder, or a mounted disk image, as an iPod, for trying ipabs without one:
//   swift run --package-path core ipod-standin /Volumes/TestPod
// The model number defaults to MA147, an iPod Video, whose database needs no signature.
let arguments = Array(CommandLine.arguments.dropFirst())
guard let folder = arguments.first else {
	FileHandle.standardError.write(Data("usage: ipod-standin <folder> [model number]\n".utf8))
	exit(2)
}
do {
	try Ipod.initStandIn(at: folder, model: arguments.count > 1 ? arguments[1] : "MA147")
} catch {
	FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
	exit(1)
}

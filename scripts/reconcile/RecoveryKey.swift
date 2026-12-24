import Foundation
import Security
import Darwin

func stop(_ text:String) -> Never {
  FileHandle.standardError.write(Data((text+"\n").utf8))
  exit(1)
}
let args = Array(CommandLine.arguments.dropFirst())
let service = "art.anxinban.yx.recovery.20261224-1205"
let account = "yx-preserve-20261224-1205"
let match: [String:Any] = [
  kSecClass as String: kSecClassGenericPassword,
  kSecAttrService as String: service, kSecAttrAccount as String: account,
  kSecAttrSynchronizable as String: false
]
func readKey() -> Data? {
  var q=match
  q[kSecReturnData as String]=true
  var obj: CFTypeRef?
  let status=SecItemCopyMatching(q as CFDictionary,&obj)
  if status==errSecItemNotFound { return nil }
  guard status==errSecSuccess,let value=obj as? Data else {stop("keychain read status \(status)")}
  return value
}
func valid(_ data:Data) -> Bool {
  data.count == 96 && data.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}
if args == ["status"] {
  if let key=readKey(){ guard valid(key) else { stop("invalid record") }; print("present") }else{print("absent")}
} else if args == ["store"] {
  guard readKey()==nil && isatty(0)==0 else {stop("refusing replacement or interactive input")}
  var key=FileHandle.standardInput.readDataToEndOfFile()
  if key.last==10 {key.removeLast()}
  guard valid(key) else {stop("invalid input")}
  var q=match
  q[kSecValueData as String]=key
  q[kSecAttrLabel as String]="研学备份恢复 20261224-1205"
  let status=SecItemAdd(q as CFDictionary,nil)
  guard status == errSecSuccess,readKey()==key else {stop("keychain store status \(status)")}
  print("stored, verified")
} else if args.count==2 && args[0]=="decrypt" {
  let url=URL(fileURLWithPath:args[1]).standardizedFileURL
  guard isatty(1)==0, ["data.tar.gpg","config.tar.zst.gpg","images.tar.zst.gpg"].contains(url.lastPathComponent),
    let key=readKey(),valid(key) else {stop("invalid archive, output or missing recovery key")}
  let proc=Process(), input=Pipe()
  proc.executableURL=URL(fileURLWithPath:"/opt/homebrew/bin/gpg")
  proc.arguments=["--no-options","--batch","--no-symkey-cache","--pinentry-mode","loopback","--passphrase-fd","0","--decrypt",url.path]
  proc.standardInput=input
  proc.environment=["PATH":"/opt/homebrew/bin:/usr/bin:/bin","GNUPGHOME":ProcessInfo.processInfo.environment["GNUPGHOME"] ?? "/nonexistent"]
  try proc.run()
  input.fileHandleForWriting.write(key+Data([10]))
  input.fileHandleForWriting.closeFile()
  proc.waitUntilExit()
  exit(proc.terminationStatus)
} else {stop("Usage: RecoveryKey status | store | decrypt <archive>")}

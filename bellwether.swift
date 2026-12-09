import Foundation
import Darwin

typealias Row = [String: Any]
let dash = "—"
let esc = "\u{001B}["
let reset = esc + "0m"
let ink = esc + "38;5;252m"
let dim = esc + "38;5;245m"
let cyan = esc + "38;5;51m"
let green = esc + "38;5;114m"
let amber = esc + "38;5;221m"
let rose = esc + "38;5;210m"
let bold = esc + "1m"

struct Quote {
    let bid: Double, ask: Double, bs: Int, az: Int, time: Double
    var valid: Bool { bid > 0 && ask >= bid && bs > 0 && az > 0 }
    var mid: Double? { valid ? (ask + bid) / 2 : nil }
    var spread: Double? { valid ? ask - bid : nil }
    var age: Double { max(0, Date().timeIntervalSince1970 - time) }
    init?(_ row: Row) {
        guard let bp = (row["bp"] as? NSNumber)?.doubleValue,
              let ap = (row["ap"] as? NSNumber)?.doubleValue,
              let t = (row["t"] as? NSNumber)?.doubleValue,
              bp.isFinite, ap.isFinite, t.isFinite, t > 0, bp >= 0, ap >= 0 else { return nil }
        bid = bp; ask = ap; time = t / 1000
        bs = (row["bs"] as? NSNumber)?.intValue ?? 0
        az = (row["as"] as? NSNumber)?.intValue ?? 0
    }
}

func formatStrike(_ s: Double) -> String {
    var n = String(format: "%.3f", s)
    while n.hasSuffix("0") { n.removeLast() }
    if n.hasSuffix(".") { n.removeLast() }
    return n
}

struct Contract {
    let symbol: String, root: String, expiry: String, side: String, strike: Double
    init?(_ input: String) {
        let full = input.uppercased()
        let bare = full.hasPrefix("O:") ? String(full.dropFirst(2)) : full
        guard bare.range(of: #"^[A-Z][A-Z0-9.]{0,9}[0-9]{6}[CP][0-9]{8}$"#, options: .regularExpression) != nil else { return nil }
        let tail = Array(bare.suffix(15))
        guard let numeric = Double(String(tail.suffix(8))) else { return nil }
        let date = "20" + String(tail[0...1]) + "-" + String(tail[2...3]) + "-" + String(tail[4...5])
        guard validateDate(date) else { return nil }
        symbol = "O:" + bare; root = String(bare.dropLast(15)); expiry = date
        side = String(tail[6]); strike = numeric / 1000
    }
}
func validateDate(_ value: String) -> Bool {
    let d = DateFormatter()
    d.calendar = Calendar(identifier: .gregorian); d.locale = Locale(identifier: "en_US_POSIX")
    d.timeZone = TimeZone(secondsFromGMT: 0); d.dateFormat = "yyyy-MM-dd"; d.isLenient = false
    guard let date = d.date(from: value) else { return false }
    return d.string(from: date) == value
}
func ladder(root: String, expiry: String, center: Double, step: Double, wings: Int) -> [Contract]? {
    guard validateDate(expiry), expiry.hasPrefix("20"), root.range(of: #"^[A-Z][A-Z0-9.]{0,9}$"#,options:.regularExpression) != nil,
          (0...5).contains(wings), center.isFinite, step.isFinite, center > 0, step >= 0.001, center <= 99_999, step <= 99_999 else {return nil}
    let exp = expiry.dropFirst(2).replacingOccurrences(of:"-",with:"")
    let strikes = (-wings...wings).map { center + Double($0) * step }
    guard strikes.allSatisfy({$0 > 0 && $0 < 100_000 && abs($0 * 1000 - ($0 * 1000).rounded()) < 0.00001}) else {return nil}
    return strikes.flatMap { k in ["C","P"].compactMap { side in
        Contract(root + exp + side + String(format:"%08d",Int((k * 1000).rounded())))
    }}
}
func rows(_ payload: String) -> [Row] {
    guard let data = payload.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) else { return [] }
    if let list = obj as? [Row] { return list }
    if let row = obj as? Row { return [row] }
    return []
}
func authPayload(_ token: String) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: ["action":"auth","params":token])
    return String(decoding: data, as: UTF8.self)
}
func subscription(_ contracts: [Contract]) -> String {
    let topics = contracts.map { "Q." + $0.symbol }.joined(separator: ",")
    return "{\"action\":\"subscribe\",\"params\":\"" + topics + "\"}"
}

actor Tape {
    var values: [String: Quote] = [:]
    let allowed: Set<String>
    var state = "CONNECTING"
    var detail = "Waiting for Massive"
    var connected = false
    var halted = false
    init(_ contracts: [Contract]) { allowed = Set(contracts.map(\.symbol)) }
    struct View {
        let values: [String:Quote], state: String, detail: String, connected: Bool, halted: Bool
    }
    func view() -> View { View(values:values,state:state,detail:detail,connected:connected,halted:halted) }
    func status(_ s: String, _ d: String, online: Bool = false, stop: Bool = false) {
        state=s; detail=d; connected=online; halted=stop
    }
    func ingest(_ row: Row) {
        guard row["ev"] as? String == "Q", let sym = row["sym"] as? String,
              allowed.contains(sym), let q = Quote(row) else { return }
        if let old = values[sym], old.time > q.time {return}
        values[sym] = q
    }
}
func receive(_ socket: URLSessionWebSocketTask) async throws -> [Row] {
    switch try await socket.receive() {
    case .string(let text): return rows(text)
    case .data(let data): return rows(String(decoding:data,as:UTF8.self))
    @unknown default: return []
    }
}
enum FeedError: Error { case authorization, timeout }
func connect(_ key: String, _ contracts: [Contract], _ tape: Tape) async {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 15
    config.urlCache = nil
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    var delay = 2
    while !Task.isCancelled {
        await tape.status("CONNECTING","Opening Massive’s options feed")
        let endpoint = URL(string:"wss://socket.massive.com/options")!
        let sock = session.webSocketTask(with: endpoint)
        sock.resume()
        do {
            try await sock.send(.string(try authPayload(key)))
            var subscribed = false
            while !Task.isCancelled {
                let batch = try await receive(sock)
                for row in batch {
                    if row["ev"] as? String == "status" {
                        let stat = (row["status"] as? String ?? "").lowercased()
                        let msg = (row["message"] as? String ?? "").lowercased()
                        if stat == "auth_success" && !subscribed {
                            try await sock.send(.string(subscription(contracts)))
                            delay = 2; subscribed = true
                            await tape.status("CONNECTED","Waiting for quotes. Check session and contract if empty.",online:true)
                        } else if stat == "auth_failed" || stat == "not_authorized" || stat == "max_connections" || (stat == "error" && (msg.contains("authoriz") || msg.contains("permission") || msg.contains("entitl") || msg.contains("connection"))) {
                            let d = stat == "max_connections" || msg.contains("connection") ? "Close any other Massive options connection and retry." : "Check the API key and Options Advanced quote access."
                            await tape.status("FEED REJECTED",d,stop:true)
                            throw FeedError.authorization
                        } else if subscribed && stat == "error" {
                            await tape.status("SUBSCRIPTION ERROR","Verify the contract symbols and quote entitlement.",stop:true)
                            throw FeedError.authorization
                        }
                    } else {
                        await tape.ingest(row)
                    }
                }
            }
        } catch FeedError.authorization {
            sock.cancel(with:.normalClosure,reason:nil)
            return
        } catch {
            sock.cancel(with:.goingAway,reason:nil)
            if Task.isCancelled { return }
            await tape.status("OFFLINE","Feed unavailable. Retrying in \(delay)s; values shown are last received.")
            try? await Task.sleep(for:.seconds(delay))
            delay = min(30,delay * 2)
        }
    }
}

func cell(_ s: String, _ width: Int, left: Bool = false) -> String {
    let clipped = String(s.prefix(width))
    let pad = String(repeating:" ",count:max(0,width-clipped.count))
    return left ? clipped+pad : pad+clipped
}
func px(_ v: Double?) -> String { v.map { String(format:"%.2f",$0) } ?? dash }
func exTime() -> String {
    let f = DateFormatter(); f.dateFormat = "HH:mm:ss 'ET'"; f.locale = Locale(identifier:"en_US_POSIX")
    f.timeZone = TimeZone(identifier:"America/New_York"); return f.string(from:Date())
}
func frame(_ v:Tape.View, _ contracts:[Contract], demo:Bool, ansi:Bool) -> String {
    let color: (String,String) -> String = { s,c in ansi ? c+s+reset : s }
    let block = demo ? "DEMO • SIMULATED" : v.state
    let badge = demo ? amber : (v.connected ? green : rose)
    var out = "  " + color("BELLWETHER",bold+cyan) + "   " + color("OPTIONS / QUOTE MONITOR",dim) + "     " + color(block,bold+badge) + "\n"
    out += "  " + color(Set(contracts.map(\.root)).sorted().joined(separator:" · "),bold+ink) + "   " + color(exTime(),dim) + "   " + color("\(v.values.count)/\(contracts.count) quoting",dim) + "\n\n"
    out += "  " + color("─" + String(repeating:"─",count:71),dim) + "\n"
    out += "  " + color(cell("CONTRACT",25,left:true)+cell("BID",8)+cell("ASK",8)+cell("MID",8)+cell("WIDTH",8)+cell("SIZE",8)+cell("AGE",7),bold+dim) + "\n"
    for c in contracts {
        let q = v.values[c.symbol]
        let age = q.map { $0.age >= 3600 ? ">1h" : String(format:"%.0fs",$0.age) } ?? dash
        let contract = String(c.expiry.suffix(5)) + "  " + c.root + " " + formatStrike(c.strike) + c.side
        let s = q.map { "\($0.bs)/\($0.az)" } ?? dash
        let stale = q.map { $0.age > 30 || !v.connected } ?? true
        out += "  " + color(cell(contract,25,left:true),stale ? dim : ink)
        out += color(cell(px(q?.bid),8),stale ? dim : green) + color(cell(px(q?.ask),8),stale ? dim : rose)
        out += color(cell(px(q?.mid),8),stale ? dim : bold+ink)
        out += color(cell(px(q?.spread),8),stale ? dim : cyan) + color(cell(s,8),dim) + color(cell(age,7),stale && q != nil ? amber : dim) + "\n"
    }
    out += "  " + color(String(repeating:"─",count:72),dim) + "\n"
    out += "  " + color(demo ? "Synthetic quotes. No network or key used." : v.detail,dim) + "\n"
    out += "  " + color("Size = bid/ask contracts   ·   Age >30s dimmed   ·   Ctrl-C to quit",dim) + "\n"
    return out
}
func demoTick(_ contracts: [Contract], _ tape:Tape, _ tick:Int) async {
    await tape.status("SIMULATED","",online:true)
    for (i,c) in contracts.enumerated() {
        let mid = 1.25 + Double(i) / 3 + sin(Double(i + tick) / 4) * 0.2
        let time = Date().timeIntervalSince1970 * 1000
        await tape.ingest(["ev":"Q","sym":c.symbol,"bp":mid-0.025,"ap":mid+0.025,"bs":4+i,"as":8+i,"t":time])
    }
}
func fail(_ message:String) -> Never {
    FileHandle.standardError.write(Data(("Bellwether: " + message + "\n").utf8)); exit(2)
}
let help = """
Bellwether · read-only options quote terminal

  ./bellwether --demo
  ./bellwether --date YYYY-MM-DD --root SPY --strike 680 --step 1 --wings 2
  ./bellwether O:CONTRACT O:ANOTHERCONTRACT

Run with MASSIVE_API_KEY or POLYGON_API_KEY in your local environment.
--date/--root/--strike constructs exact OCC symbols; verify listed strikes and expiry.
SPXW is the contract root for many SPX weekly and same-day expiries; verify the series.
--demo --once prints one synthetic frame and exits. Ctrl-C quits.
"""
@main struct Bellwether {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        if args.contains("--help") || args.contains("-h") || args.isEmpty {print(help); return}
        if args == ["--self-test"] {
            let c = ladder(root:"SPY",expiry:"2026-12-11",center:680,step:1,wings:1)!
            precondition(c.count == 6 && c[2].symbol == "O:SPY261211C00680000")
            precondition(ladder(root:"SPY",expiry:"2026-02-31",center:680,step:1,wings:1) == nil)
            let tape = Tape(c)
            let fixture = "[{\"ev\":\"Q\",\"sym\":\"O:SPY261211C00680000\",\"bp\":1.0,\"ap\":1.2,\"bs\":8,\"as\":3,\"t\":1797000000000}]"
            for row in rows(fixture) {await tape.ingest(row)}
            if var stale = rows(fixture).first {stale["t"] = 1796999999000; stale["bp"] = 0.01; await tape.ingest(stale)}
            let v = await tape.view()
            precondition(v.values.count == 1 && v.values[c[2].symbol]?.mid == 1.1)
            precondition(subscription(c).contains("Q.O:SPY261211C00680000"))
            precondition(frame(v,c,demo:true,ansi:false).contains("DEMO • SIMULATED"))
            print("Passed: contract construction, calendar validation, subscription, quote decoding, stale update guard, rendering.")
            return
        }
        let demo = args.contains("--demo")
        let once = args.contains("--once")
        if once && !demo {fail("--once is for demo only.")}
        let raw = args.filter { !["--demo","--once"].contains($0) }
        let contracts:[Contract]
        if demo {
            guard raw.isEmpty else {fail("--demo uses its own sample ladder.")}
            contracts = ladder(root:"SPY",expiry:"2026-12-11",center:680,step:1,wings:2)!
        } else if raw.first?.hasPrefix("--") == true {
            guard raw.count.isMultiple(of:2) else {fail("Each option needs a value. See --help.")}
            var opts:[String:String] = [:]
            for i in stride(from:0,to:raw.count,by:2) {
                guard ["--date","--root","--strike","--step","--wings"].contains(raw[i]) else { fail("Unknown option: "+raw[i]) }
                opts[raw[i]]=raw[i+1]
            }
            guard let date=opts["--date"],let strike=Double(opts["--strike"] ?? ""),let step=Double(opts["--step"] ?? "1"),
                  let wings=Int(opts["--wings"] ?? "2"),
                  let c=ladder(root:(opts["--root"] ?? "SPY").uppercased(),expiry:date,center:strike,step:step,wings:wings)
            else {fail("Invalid date, root, strike, step or wings. See --help.")}
            contracts=c
        } else {
            let c=raw.compactMap(Contract.init)
            guard !c.isEmpty,c.count==raw.count,c.count<=20 else {fail("Provide 1–20 exact Massive option symbols. See --help.")}
            var seen=Set<String>();contracts=c.filter{seen.insert($0.symbol).inserted}
        }
        let ansi=isatty(STDOUT_FILENO) == 1
        if !ansi && !once {fail("Run in an interactive terminal, or use --demo --once.")}
        let tape=Tape(contracts)
        if demo {
            await demoTick(contracts,tape,0)
        } else {
            let env=ProcessInfo.processInfo.environment
            guard let key=(env["MASSIVE_API_KEY"] ?? env["POLYGON_API_KEY"])?.trimmingCharacters(in:.whitespacesAndNewlines),!key.isEmpty else {
                fail("Set MASSIVE_API_KEY locally, or use --demo. Never paste your key in chat.")
            }
            Task { await connect(key,contracts,tape) }
        }
        var tick=0
        repeat {
            let view=await tape.view()
            let top = ansi ? esc+(tick == 0 ? "2J":"H")+(tick == 0 ? esc+"H":"") : ""
            let bottom = ansi ? esc+"J" : ""
            FileHandle.standardOutput.write(Data((top+frame(view,contracts,demo:demo,ansi:ansi)+bottom).utf8))
            if once || view.halted { break }
            try? await Task.sleep(for:.milliseconds(750));tick += 1
            if demo { await demoTick(contracts,tape,tick) }
        } while !Task.isCancelled
    }
}

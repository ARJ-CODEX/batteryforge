// BatteryForge history-statistics helper by A.R.J.
// Benchmark counterpart to core.js historyStats: reads "percent,powerW"
// lines on stdin and prints count/min/max/avg percent and average
// discharge watts as JSON. Not shipped unless the benchmark justifies it.
use std::io::Read;

fn main() {
    let mut input = String::new();
    if std::io::stdin().read_to_string(&mut input).is_err() {
        println!("{{\"count\":0}}");
        return;
    }
    let mut count: u64 = 0;
    let mut min_pct = f64::INFINITY;
    let mut max_pct = f64::NEG_INFINITY;
    let mut sum_pct = 0.0f64;
    let mut discharge_sum = 0.0f64;
    let mut discharge_count: u64 = 0;
    // Same safety cap as the JavaScript history bound is NOT applied here:
    // the benchmark feeds identical rows to both and compares statistics
    // over all of them, so the cap lives in appendHistory, not in stats.
    for line in input.lines() {
        let mut parts = line.split(',');
        let percent: f64 = match parts.next().and_then(|s| s.trim().parse().ok()) {
            Some(v) => v,
            None => continue,
        };
        let power: f64 = parts
            .next()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0.0);
        count += 1;
        if percent < min_pct {
            min_pct = percent;
        }
        if percent > max_pct {
            max_pct = percent;
        }
        sum_pct += percent;
        if power < 0.0 {
            discharge_sum += -power;
            discharge_count += 1;
        }
    }
    if count == 0 {
        println!("{{\"count\":0,\"minPercent\":null,\"maxPercent\":null,\"avgPercent\":null,\"avgDischargeW\":null}}");
        return;
    }
    let avg_pct = (sum_pct / count as f64 * 10.0).round() / 10.0;
    let avg_discharge = if discharge_count > 0 {
        format!("{:.2}", (discharge_sum / discharge_count as f64 * 100.0).round() / 100.0)
    } else {
        "null".to_string()
    };
    println!(
        "{{\"count\":{},\"minPercent\":{},\"maxPercent\":{},\"avgPercent\":{},\"avgDischargeW\":{}}}",
        count,
        min_pct as i64,
        max_pct as i64,
        avg_pct,
        avg_discharge
    );
}

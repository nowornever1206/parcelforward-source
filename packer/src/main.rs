//! packer: calculation helper for the app (unit 17). One JSON request on stdin, one JSON answer on stdout.
//! It gets numbers only (order code, parcel count, grams) and has no file, database or network access.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Read;

const MAX_ORDERS: usize = 5_000;
// First fit compares each piece with every open box: 20 000 parcels keeps the worst case well under a second.
const MAX_PARCELS: u64 = 20_000;
const MAX_GRAMS: u64 = 10_000_000_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    max_grams: u64,
    orders: Vec<Order>,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Order {
    code: String,
    parcels: u64,
    /// Weight of all these parcels together. One parcel is taken as an equal share.
    grams: u64,
}

#[derive(Serialize, Debug, PartialEq)]
struct Answer {
    boxes: Vec<PackedBox>,
}

#[derive(Serialize, Debug, PartialEq)]
struct PackedBox {
    grams: u64,
    /// One parcel alone is heavier than the limit: it sits in this box by itself.
    overweight: bool,
    items: Vec<Item>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
struct Item {
    code: String,
    parcels: u64,
}

struct Piece {
    code: String,
    chunk: u64,
    parcels: u64,
    grams: u64,
}

/// Grams of parcels `from..to` of an order: shares are cut from the running total, so they always add up exactly.
fn share(o: &Order, from: u64, to: u64) -> u64 {
    let at = |k: u64| (o.grams as u128 * k as u128 / o.parcels as u128) as u64;
    at(to) - at(from)
}

fn check(req: &Request) -> Result<(), String> {
    if req.max_grams == 0 || req.max_grams > MAX_GRAMS {
        return Err("maxGrams out of range".into());
    }
    if req.orders.len() > MAX_ORDERS {
        return Err("too many orders".into());
    }
    let mut seen = HashSet::new();
    let mut parcels = 0u64;
    for o in &req.orders {
        if o.code.is_empty() || o.code.len() > 40 {
            return Err("bad order code".into());
        }
        if !seen.insert(o.code.as_str()) {
            return Err("order code given twice".into());
        }
        if o.parcels == 0 || o.parcels > MAX_PARCELS || o.grams == 0 || o.grams > MAX_GRAMS {
            return Err("parcels or grams out of range".into());
        }
        parcels += o.parcels;
        if parcels > MAX_PARCELS {
            return Err("too many parcels".into());
        }
    }
    Ok(())
}

/// An order that fits stays whole; a heavier one is cut into the largest runs of parcels that fit.
fn pieces(o: &Order, max: u64) -> Vec<Piece> {
    if o.grams <= max {
        return vec![Piece { code: o.code.clone(), chunk: 0, parcels: o.parcels, grams: o.grams }];
    }
    let mut out = Vec::new();
    let mut from = 0;
    while from < o.parcels {
        let mut to = from + 1;
        while to < o.parcels && share(o, from, to + 1) <= max {
            to += 1;
        }
        out.push(Piece { code: o.code.clone(), chunk: out.len() as u64, parcels: to - from, grams: share(o, from, to) });
        from = to;
    }
    out
}

/// First fit decreasing: heaviest piece first, each into the first box with room. Same input, same answer.
fn pack(req: &Request) -> Result<Answer, String> {
    check(req)?;
    let max = req.max_grams;
    let mut all: Vec<Piece> = req.orders.iter().flat_map(|o| pieces(o, max)).collect();
    all.sort_by(|a, b| b.grams.cmp(&a.grams).then_with(|| a.code.cmp(&b.code)).then_with(|| a.chunk.cmp(&b.chunk)));

    let mut boxes: Vec<PackedBox> = Vec::new();
    for p in all {
        let item = Item { code: p.code, parcels: p.parcels };
        if p.grams > max {
            boxes.push(PackedBox { grams: p.grams, overweight: true, items: vec![item] });
            continue;
        }
        match boxes.iter_mut().find(|b| !b.overweight && b.grams + p.grams <= max) {
            Some(b) => {
                b.grams += p.grams;
                b.items.push(item);
            }
            None => boxes.push(PackedBox { grams: p.grams, overweight: false, items: vec![item] }),
        }
    }
    Ok(Answer { boxes })
}

fn main() {
    let mut input = String::new();
    // 2 MB is far above 5 000 orders; a larger body is refused instead of read.
    let read = std::io::stdin().take(2_000_001).read_to_string(&mut input);
    let answer = match read {
        Ok(n) if n <= 2_000_000 => serde_json::from_str::<Request>(&input).map_err(|e| e.to_string()).and_then(|r| pack(&r)),
        Ok(_) => Err("input too large".into()),
        Err(e) => Err(e.to_string()),
    };
    match answer {
        Ok(a) => println!("{}", serde_json::to_string(&a).expect("answer serialises")),
        Err(e) => {
            eprintln!("packer: {e}");
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn req(max: u64, orders: &[(&str, u64, u64)]) -> Request {
        Request { max_grams: max, orders: orders.iter().map(|&(c, p, g)| Order { code: c.into(), parcels: p, grams: g }).collect() }
    }

    /// Every parcel placed exactly once, weights add up, no box over the limit unless it is one flagged parcel.
    fn assert_valid(r: &Request, a: &Answer) {
        let mut placed: HashMap<&str, u64> = HashMap::new();
        let mut grams = 0;
        for b in &a.boxes {
            assert!(!b.items.is_empty());
            if b.overweight {
                assert!(b.items.len() == 1 && b.items[0].parcels == 1 && b.grams > r.max_grams);
            } else {
                assert!(b.grams <= r.max_grams, "box over the limit");
            }
            grams += b.grams;
            for i in &b.items {
                *placed.entry(i.code.as_str()).or_default() += i.parcels;
            }
        }
        assert_eq!(placed.len(), r.orders.len());
        for o in &r.orders {
            assert_eq!(placed[o.code.as_str()], o.parcels, "parcels of {}", o.code);
        }
        assert_eq!(grams, r.orders.iter().map(|o| o.grams).sum::<u64>());
    }

    // Small fixed generator: tests need repeatable numbers, not a crate.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self, below: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % below
        }
    }

    /// Fewest boxes for a few weights, by trying every placement.
    fn best(weights: &[u64], max: u64) -> usize {
        fn go(w: &[u64], max: u64, boxes: &mut Vec<u64>, best: &mut usize) {
            if boxes.len() >= *best {
                return;
            }
            let Some((&first, rest)) = w.split_first() else {
                *best = boxes.len();
                return;
            };
            for i in 0..boxes.len() {
                if boxes[i] + first <= max {
                    boxes[i] += first;
                    go(rest, max, boxes, best);
                    boxes[i] -= first;
                }
            }
            boxes.push(first);
            go(rest, max, boxes, best);
            boxes.pop();
        }
        let mut b = weights.len() + 1;
        go(weights, max, &mut Vec::new(), &mut b);
        b
    }

    #[test]
    fn no_orders_no_boxes() {
        assert_eq!(pack(&req(30_000, &[])).unwrap().boxes.len(), 0);
    }

    #[test]
    fn exact_fit_shares_one_box() {
        let r = req(30_000, &[("A", 2, 10_000), ("B", 1, 20_000)]);
        let a = pack(&r).unwrap();
        assert_valid(&r, &a);
        assert_eq!(a.boxes.len(), 1);
        assert_eq!(a.boxes[0].grams, 30_000);
    }

    #[test]
    fn order_that_fits_is_not_split() {
        let r = req(30_000, &[("A", 5, 25_000), ("B", 5, 25_000)]);
        let a = pack(&r).unwrap();
        assert_valid(&r, &a);
        assert!(a.boxes.iter().all(|b| b.items.len() == 1 && b.items[0].parcels == 5));
    }

    #[test]
    fn heavy_order_is_split_by_parcel() {
        // 40 parcels of 10 kg at 30 kg per box: 3 parcels per box, 14 boxes.
        let r = req(30_000, &[("A", 40, 400_000)]);
        let a = pack(&r).unwrap();
        assert_valid(&r, &a);
        assert_eq!(a.boxes.len(), 14);
        assert_eq!(a.boxes.iter().filter(|b| b.items[0].parcels == 3).count(), 13);
    }

    #[test]
    fn one_parcel_over_the_limit_sits_alone_and_is_flagged() {
        let r = req(30_000, &[("A", 1, 45_000), ("B", 1, 1_000)]);
        let a = pack(&r).unwrap();
        assert_valid(&r, &a);
        assert_eq!(a.boxes.len(), 2);
        assert!(a.boxes.iter().any(|b| b.overweight && b.items[0].code == "A"));
    }

    #[test]
    fn uneven_grams_still_add_up() {
        let r = req(1_000, &[("A", 7, 3_001)]);
        assert_valid(&r, &pack(&r).unwrap());
    }

    #[test]
    fn same_input_same_answer_whatever_the_order() {
        let mut r = req(30_000, &[("C", 2, 9_000), ("A", 1, 9_000), ("B", 3, 21_000), ("D", 9, 99_000)]);
        let first = pack(&r).unwrap();
        r.orders.reverse();
        assert_eq!(first, pack(&r).unwrap());
    }

    #[test]
    fn bad_input_is_refused() {
        assert!(pack(&req(0, &[])).is_err());
        assert!(pack(&req(30_000, &[("A", 0, 1_000)])).is_err());
        assert!(pack(&req(30_000, &[("A", 1, 0)])).is_err());
        assert!(pack(&req(30_000, &[("", 1, 1_000)])).is_err());
        assert!(pack(&req(30_000, &[("A", 1, 1_000), ("A", 1, 1_000)])).is_err());
        assert!(pack(&req(30_000, &[("A", MAX_PARCELS + 1, 1_000)])).is_err());
        assert!(serde_json::from_str::<Request>(r#"{"maxGrams":1,"orders":[],"extra":1}"#).is_err());
        assert!(serde_json::from_str::<Request>(r#"{"maxGrams":-1,"orders":[]}"#).is_err());
    }

    #[test]
    fn random_inputs_place_every_parcel_once() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        for _ in 0..200 {
            let max = 1_000 + rng.next(50_000);
            let orders: Vec<Order> = (0..1 + rng.next(40))
                .map(|i| Order { code: format!("O{i}"), parcels: 1 + rng.next(12), grams: 1 + rng.next(max * 3) })
                .collect();
            let r = Request { max_grams: max, orders };
            let a = pack(&r).unwrap();
            assert_valid(&r, &a);
            // Normal boxes hold at most `max` each, so there cannot be fewer than their weight needs.
            let normal: Vec<&PackedBox> = a.boxes.iter().filter(|b| !b.overweight).collect();
            let grams: u64 = normal.iter().map(|b| b.grams).sum();
            assert!(normal.len() as u64 >= grams.div_ceil(max));
        }
    }

    #[test]
    fn small_inputs_stay_close_to_the_fewest_boxes() {
        let mut rng = Rng(0xD1B5_4A32_D192_ED03);
        for _ in 0..200 {
            let max = 100 + rng.next(900);
            let weights: Vec<u64> = (0..1 + rng.next(9)).map(|_| 1 + rng.next(max)).collect();
            let orders = weights.iter().enumerate().map(|(i, &g)| Order { code: format!("O{i}"), parcels: 1, grams: g }).collect();
            let r = Request { max_grams: max, orders };
            let a = pack(&r).unwrap();
            assert_valid(&r, &a);
            let opt = best(&weights, max);
            // First fit decreasing never needs more than 11/9 of the fewest boxes plus 6/9.
            assert!(a.boxes.len() * 9 <= opt * 11 + 6, "{} boxes, best {}", a.boxes.len(), opt);
            assert!(a.boxes.len() >= opt);
        }
    }
}

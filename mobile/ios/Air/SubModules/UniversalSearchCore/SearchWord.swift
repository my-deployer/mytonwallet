/// A normalized word as Unicode code points, the unit in which lengths and edits are counted
typealias SearchWord = [Unicode.Scalar]

extension SearchWord {
    func matchKind(in candidate: SearchWord, policy: UniversalSearchMatchingPolicy) -> SearchMatchKind? {
        if candidate.starts(with: self) {
            if candidate.count == count { return .exactWord }
            if count >= policy.minimumPrefixLength { return .wordPrefix }
        }

        if count >= policy.minimumSubstringLength, candidate.hasPart(self) { return .substring }
        if count >= policy.minimumFuzzyLength, candidate.count >= policy.minimumFuzzyLength, isOneEdit(from: candidate) {
            return .fuzzy
        }

        return nil
    }

    func hasPart(_ part: SearchWord) -> Bool {
        guard let first = part.first, part.count <= count else { return false }

        return (0...(count - part.count)).contains { start in
            self[start] == first && self[start..<(start + part.count)].elementsEqual(part)
        }
    }

    private func isOneEdit(from other: SearchWord) -> Bool {
        guard abs(count - other.count) <= 1 else { return false }

        let commonLength = zip(self, other).prefix { $0 == $1 }.count
        let tail = self[commonLength...]
        let otherTail = other[commonLength...]
        if count == other.count {
            return tail.dropFirst().elementsEqual(otherTail.dropFirst())
        }

        return count > other.count
            ? tail.dropFirst().elementsEqual(otherTail)
            : tail.elementsEqual(otherTail.dropFirst())
    }
}

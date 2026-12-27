import CoreGraphics

/// Four overlapping polygons that a strong blur turns into a soft four-color mesh, as behind the Receive header and the
/// Futures stories. Each polygon takes one color of a four-color palette: top left, top right, bottom right, bottom left.
public enum PolygonMesh {
    public static let referenceSize = CGSize(width: 402, height: 360)

    public struct Polygon: Sendable {
        public let colorIndex: Int
        let frame: CGRect
        let points: [CGPoint]

        /// The outline in the reference frame
        public var path: CGPath {
            let path = CGMutablePath()
            guard let first = points.first else { return path }
            path.move(to: CGPoint(x: frame.minX + first.x, y: frame.minY + first.y))
            for point in points.dropFirst() {
                path.addLine(to: CGPoint(x: frame.minX + point.x, y: frame.minY + point.y))
            }
            path.closeSubpath()
            return path
        }
    }

    public static let polygons = [
        Polygon(
            colorIndex: 0,
            frame: CGRect(x: 0, y: -4.0099, width: 275.4613, height: 229.0099),
            points: [
                CGPoint(x: 0, y: 0),
                CGPoint(x: 275.4613, y: 0),
                CGPoint(x: 223.4610, y: 180.6393),
                CGPoint(x: 0, y: 229.0099),
            ]
        ),
        Polygon(
            colorIndex: 1,
            frame: CGRect(x: 127.4523, y: -7.5743, width: 274.5478, height: 216.0891),
            points: [
                CGPoint(x: 28.0279, y: 0),
                CGPoint(x: 274.5478, y: 0),
                CGPoint(x: 274.5478, y: 168.1811),
                CGPoint(x: 75.5800, y: 216.0891),
                CGPoint(x: 0, y: 183.6226),
            ]
        ),
        Polygon(
            colorIndex: 2,
            frame: CGRect(x: 126.5386, y: 157.7227, width: 275.4613, height: 202.2773),
            points: [
                CGPoint(x: 52.0004, y: 48.3706),
                CGPoint(x: 275.4613, y: 0),
                CGPoint(x: 275.4613, y: 202.2773),
                CGPoint(x: 0, y: 202.2773),
            ]
        ),
        Polygon(
            colorIndex: 3,
            frame: CGRect(x: 0, y: 175.5446, width: 292.8205, height: 184.9010),
            points: [
                CGPoint(x: 0, y: 47.9080),
                CGPoint(x: 198.9678, y: 0),
                CGPoint(x: 292.8205, y: 32.4666),
                CGPoint(x: 246.5198, y: 184.9010),
                CGPoint(x: 0, y: 184.9010),
            ]
        ),
    ]
}

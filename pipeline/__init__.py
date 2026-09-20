"""AI pipeline for Live Digital Ethnography.

The modelling layer the specification asks for in Python: TF-IDF and dynamic
topic modelling over sliding windows, built on scikit-learn and NumPy.

The web application and the pipeline orchestration remain TypeScript. This
package is called per window by the worker and speaks JSON over stdin/stdout,
so there is no service to deploy, no port to open, and nothing extra to start
before a demonstration.
"""

__all__ = ["dtm", "vectorise"]

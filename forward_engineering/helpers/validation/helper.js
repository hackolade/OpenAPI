const { ResolverError } = require('@apidevtools/json-schema-ref-parser');
const SwaggerParser = require('@apidevtools/swagger-parser');
const { hckFetch } = require('@hackolade/fetch');

const getError = errorItem => {
	if (errorItem.inner) {
		return {
			type: 'error',
			label: `#${errorItem.instancePath}`,
			title: errorItem.message,
			context: getInnerErrors(errorItem.inner),
		};
	}

	return {
		type: 'error',
		label: `#${errorItem.instancePath}`,
		title: errorItem.message,
		context: {
			description: errorItem.description,
		},
	};
};

const at = message => {
	if (message.path?.length) {
		return ' at #/' + message.path.join('/');
	}

	return '';
};

const indent = (message, depth = 1) => '\t'.repeat(2 * depth) + message;

const getInnerErrors = (inner, depth = 0) => {
	return uniqStrings(
		inner.map(item => {
			const formattedMessage = indent(item.message + at(item), depth);

			if (item.inner) {
				const items = getInnerErrors(item.inner, depth + 1);

				return formattedMessage + ':\n' + items;
			}

			return formattedMessage;
		}, []),
	).join('\n');
};

const uniqStrings = items => Object.keys(items.reduce((result, item) => ({ ...result, [item]: '' }), {}));

const getValidatorErrors = error => {
	if (!error) {
		return [];
	}

	if (Array.isArray(error.details)) {
		return error.details.map(getError);
	}

	return [
		{
			type: 'error',
			label: error.name,
			title: error.message,
			context: '',
		},
	];
};

const DOWNLOAD_TIMEOUT = 60000;

const downloadSchema = async ({ url }) => {
	try {
		const response = await hckFetch(url, {
			// The schema may have changed since the last validation
			cache: 'no-store',
			signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT),
		});

		if (!response.ok) {
			throw new Error(`HTTP ERROR ${response.status}`);
		}

		return Buffer.from(await response.arrayBuffer());
	} catch (error) {
		// The validation result only shows the reason of a ResolverError
		throw new ResolverError(new Error(`Error downloading ${url}: ${error.message}`), url);
	}
};

const validate = (script, options = {}) =>
	new Promise((resolve, reject) => {
		const resolveOptions = { http: { read: downloadSchema }, ...options.resolve };

		SwaggerParser.validate(script, { resolve: resolveOptions }, (err, api) => {
			const errors = getValidatorErrors(err).concat(checkPathParameters(script));

			if (errors.length === 0) {
				return resolve([
					{
						type: 'success',
						label: '',
						title: 'OpenAPI schema is valid',
						context: {
							swagger: api.swagger,
							host: api.host,
							basePath: api.basePath,
						},
					},
				]);
			}

			resolve(errors);
		});
	});

const getPathParameters = pathName => {
	const regExp = /\{([\s\S]+?)\}/;

	return (pathName.match(new RegExp(regExp, 'g')) || []).map(parameter => {
		return parameter.match(regExp)[1];
	});
};

const createPathParameterError = (pathName, parameter) => {
	return {
		type: 'error',
		label: 'Semantic Error',
		title: 'Semantic error at ' + `paths.${pathName}`,
		context: `Declared path parameter "${parameter}" needs to be defined as a path parameter at either the path or operation level`,
	};
};

const checkPathParameters = schema => {
	const requestNames = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', '$ref'];

	return Object.keys(schema.paths || {}).reduce((errors, pathName) => {
		const pathParameters = getPathParameters(pathName);
		const requests = schema.paths[pathName] || {};

		return pathParameters.reduce((errors, parameter) => {
			const findParam = param => param.name === parameter && param.in === 'path';

			return requestNames
				.filter(requestName => requests[requestName])
				.reduce((errors, requestName) => {
					const request = requests[requestName];

					if (!Array.isArray(request.parameters)) {
						return errors.concat(createPathParameterError(pathName, parameter));
					}

					const param = request.parameters.find(findParam);

					if (param) {
						return errors;
					}

					return errors.concat(createPathParameterError(pathName, parameter));
				}, errors);
		}, errors);
	}, []);
};

module.exports = {
	validate,
};
